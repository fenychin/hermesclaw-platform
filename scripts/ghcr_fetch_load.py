#!/usr/bin/env python3
"""Fetch a public GHCR image over plain HTTPS and load it into Docker.

Why: dockerd's own layer fetch stalls in this network (0 bytes over 8 min while
plain HTTPS downloads the same blobs at ~9 MB/s). This fetches manifest/config/
layers with curl, verifies every sha256 digest, assembles a docker-archive and
runs `docker load`. No build, no daemon restart, no memory pressure.

Usage: ghcr_fetch_load.py <repo> <tag> [--proxy URL] [--workdir DIR]
Example: ghcr_fetch_load.py fenychin/hermesclaw-app 8cd7f7c
"""
import argparse, hashlib, json, os, shutil, subprocess, sys, time

REG = "https://ghcr.io"
TOKEN_URL = "https://ghcr.io/token?scope=repository:{repo}:pull&service=ghcr.io"


def curl(args, proxy=None, timeout=None):
    cmd = ["curl", "-sS", "-L", "--retry", "3", "--retry-delay", "2",
           "--connect-timeout", "15", "--speed-limit", "20480", "--speed-time", "30"]
    if timeout:
        cmd += ["--max-time", str(timeout)]
    if proxy:
        cmd += ["-x", proxy]
    else:
        cmd += ["--noproxy", "*"]
    cmd += args
    r = subprocess.run(cmd, stdout=subprocess.PIPE, stderr=subprocess.PIPE)
    if r.returncode != 0:
        raise RuntimeError(f"curl failed ({r.returncode}): {r.stderr.decode()[:300]}")
    return r.stdout


def get_token(repo, proxy):
    out = curl([TOKEN_URL.format(repo=repo)], proxy=proxy, timeout=30)
    return json.loads(out)["token"]


def fetch_json(url, token, proxy, accept):
    out = curl(["-H", f"Authorization: Bearer {token}", "-H", f"Accept: {accept}", url],
               proxy=proxy, timeout=60)
    return json.loads(out)


def download_blob(reg, repo, digest, dest, token, proxy):
    if os.path.exists(dest) and _sha256(dest) == digest.split(":")[1]:
        print(f"  cached {digest[:19]}…", flush=True)
        return
    url = f"{reg}/v2/{repo}/blobs/{digest}"
    print(f"  downloading {digest[:19]}…", flush=True)
    for attempt in range(1, 5):
        try:
            data = curl(["-H", f"Authorization: Bearer {token}", url], proxy=proxy, timeout=300)
            digest_calc = hashlib.sha256(data).hexdigest()
            if digest_calc != digest.split(":")[1]:
                raise RuntimeError(f"digest mismatch {digest_calc[:12]} != {digest[:19]}")
            with open(dest, "wb") as f:
                f.write(data)
            print(f"    ok {len(data)/1048576:.1f} MB", flush=True)
            return
        except Exception as e:
            print(f"    attempt {attempt} failed: {e}", flush=True)
            if attempt == 4:
                raise
            time.sleep(3)


def _sha256(path):
    h = hashlib.sha256()
    with open(path, "rb") as f:
        for chunk in iter(lambda: f.read(1048576), b""):
            h.update(chunk)
    return h.hexdigest()


ACCEPT_INDEX = ("application/vnd.oci.image.index.v1+json,"
                "application/vnd.docker.distribution.manifest.list.v2+json")
ACCEPT_MANIFEST = ("application/vnd.oci.image.manifest.v1+json,"
                   "application/vnd.docker.distribution.manifest.v2+json")


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("repo")
    ap.add_argument("tag")
    ap.add_argument("--proxy", default=None)
    ap.add_argument("--workdir", default="/tmp/ghcr-fetch")
    args = ap.parse_args()

    repo, tag, proxy = args.repo, args.tag, args.proxy
    work = args.workdir
    os.makedirs(work, exist_ok=True)

    token = get_token(repo, proxy)
    print(f"token ok ({len(token)} chars), proxy={proxy or 'direct'}", flush=True)

    ref = f"{REG}/v2/{repo}/manifests/{tag}"
    doc = fetch_json(ref, token, proxy, ACCEPT_INDEX)
    if "manifests" in doc:
        amd = next((m for m in doc["manifests"]
                    if m.get("platform", {}).get("architecture") == "amd64"
                    and m.get("platform", {}).get("os") == "linux"), None)
        if not amd:
            sys.exit("no linux/amd64 manifest in index")
        manifest = fetch_json(f"{REG}/v2/{repo}/manifests/{amd['digest']}", token, proxy, ACCEPT_MANIFEST)
    else:
        manifest = doc

    cfg_desc = manifest["config"]
    layers = manifest["layers"]
    total = sum(l["size"] for l in layers) + cfg_desc["size"]
    print(f"layers={len(layers)} total={total/1048576:.1f} MB", flush=True)

    cfg_path = os.path.join(work, "config.json")
    download_blob(REG, repo, cfg_desc["digest"], cfg_path, token, proxy)
    with open(cfg_path) as f:
        config = json.load(f)

    layer_paths = []
    for i, l in enumerate(layers):
        p = os.path.join(work, f"layer-{i:02d}.tar")
        download_blob(REG, repo, l["digest"], p, token, proxy)
        layer_paths.append(p)

    # docker-archive: manifest.json + config json + layer tars
    archive_manifest = [{
        "Config": "config.json",
        "RepoTags": [f"{os.path.basename(repo)}:{tag}".replace("hermesclaw-app", "hermesclaw-app")],
        "Layers": [os.path.basename(p) for p in layer_paths],
    }]
    # docker load expects the tag exactly as pulled; build it explicitly
    archive_manifest[0]["RepoTags"] = [f"ghcr.io/{repo}:{tag}"]

    mpath = os.path.join(work, "manifest.json")
    with open(mpath, "w") as f:
        json.dump(archive_manifest, f)

    tar_path = os.path.join(work, f"{tag}.tar")
    print(f"assembling {tar_path}", flush=True)
    files = ["manifest.json", "config.json"] + [os.path.basename(p) for p in layer_paths]
    subprocess.run(["tar", "-cf", tar_path, "-C", work] + files, check=True)
    print(f"archive {os.path.getsize(tar_path)/1048576:.1f} MB", flush=True)

    print("docker load…", flush=True)
    r = subprocess.run(["docker", "load", "-i", tar_path], stdout=subprocess.PIPE, stderr=subprocess.PIPE, universal_newlines=True)
    print(r.stdout.strip() or r.stderr.strip(), flush=True)
    if r.returncode != 0:
        sys.exit(f"docker load failed: {r.stderr[:300]}")

    # cleanup downloaded blobs, keep the archive for reuse
    for p in layer_paths:
        os.unlink(p)
    print("DONE", flush=True)


if __name__ == "__main__":
    main()
