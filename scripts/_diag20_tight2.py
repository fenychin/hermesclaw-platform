#!/usr/bin/env python3
"""_diag20_tight2.py — Tight 精确测量（严格按 noVNC 1.7 tight.js 语义）

控制字节：filter = ctl>>4；bits0-3 = zlib 流重置标志
  filt==8 fill(3B) / filt==9 JPEG(compact 长度) / 其他=basic，filt&0x4 时再读 1B 显式 filter
  filter 0(copy): w*h*3 < 12 → 裸字节；否则 compact 长度 + 数据
  filter 1(palette): 1B(numColors-1) + numColors*3 调色板 + 数据(compact)
  filter 2(gradient): compact 长度
用法: python3 _diag20_tight2.py host port secs quality compress
"""
import socket, struct, sys, time

HOST, PORT, DUR = sys.argv[1], int(sys.argv[2]), float(sys.argv[3])
Q, C = int(sys.argv[4]), int(sys.argv[5])

s = socket.create_connection((HOST, PORT), timeout=15)
s.setsockopt(socket.IPPROTO_TCP, socket.TCP_NODELAY, 1)

def rn(n):
    b = b""
    while len(b) < n:
        c = s.recv(n - len(b))
        if not c:
            raise EOFError("closed")
        b += c
    return b

def compact():
    b0 = rn(1)[0]
    if not (b0 & 0x80):
        return b0
    b1 = rn(1)[0]
    v = (b0 & 0x7F) | ((b1 & 0x7F) << 7)
    if not (b1 & 0x80):
        return v
    return v | (rn(1)[0] << 14)

rn(12); s.sendall(b"RFB 003.008\n")
nt = rn(1)[0]; rn(nt)
s.sendall(bytes([1])); s.sendall(b"\x01"); rn(4)
si = rn(24); w, h = struct.unpack(">HH", si[:4])
nl = struct.unpack(">I", si[20:24])[0]; rn(nl)

encs = [7, 0, -32 + Q, -256 + C]
s.sendall(struct.pack(">BxH", 2, len(encs)) + b"".join(struct.pack(">i", e) for e in encs))

def req():
    s.sendall(struct.pack(">BBHHHH", 3, 0, 0, 0, w, h))

req()
frames = []
filt_hist = {}
t0 = time.time()
s.settimeout(8)
while time.time() - t0 < DUR:
    m = rn(1)[0]
    if m == 0:
        rn(1); n = struct.unpack(">H", rn(2))[0]
        ts = time.time(); tot = 0
        for _ in range(n):
            x, y, rw, rh, enc = struct.unpack(">HHHHi", rn(12))
            if enc == 7:
                ctl = rn(1)[0]
                filt = ctl >> 4
                if filt == 8:                      # fill
                    rn(3); tot += 3 + 12; filt_hist["fill"] = filt_hist.get("fill", 0) + 1
                elif filt == 9:                    # JPEG
                    ln = compact(); rn(ln); tot += ln + 12
                    filt_hist["jpeg"] = filt_hist.get("jpeg", 0) + 1
                elif filt == 10:
                    sys.exit("png unsupported")
                else:                              # basic zlib
                    f = filt
                    if f & 0x4:
                        f = rn(1)[0]
                    if f == 1:                     # palette
                        ncol = rn(1)[0] + 1
                        rn(ncol * 3)
                        ln = compact(); rn(ln); tot += ln + 12 + ncol * 3 + 1
                        filt_hist["palette"] = filt_hist.get("palette", 0) + 1
                    elif f == 0:                   # copy filter (RGB)
                        if rw * rh * 3 < 12:
                            rn(rw * rh * 3); tot += rw * rh * 3 + 12
                        else:
                            ln = compact(); rn(ln); tot += ln + 12
                        filt_hist["copy"] = filt_hist.get("copy", 0) + 1
                    elif f == 2:                   # gradient
                        ln = compact(); rn(ln); tot += ln + 12
                        filt_hist["grad"] = filt_hist.get("grad", 0) + 1
                    else:
                        sys.exit(f"basic filter {f} unknown")
            elif enc == 0:
                rn(rw * rh * 4); tot += rw * rh * 4 + 12; filt_hist["raw"] = filt_hist.get("raw", 0) + 1
            elif enc == 1:
                rn(4); filt_hist["copyrect"] = filt_hist.get("copyrect", 0) + 1
            else:
                sys.exit(f"enc {enc} unknown")
        frames.append((ts, tot)); req()
    elif m == 1:
        rn(5); rn(6)
    elif m == 2:
        pass
    elif m == 3:
        rn(3); rn(struct.unpack(">I", rn(4))[0])
    else:
        sys.exit(f"msg {m}")

if len(frames) >= 2:
    d = frames[-1][0] - frames[0][0]
    tot = sum(f[1] for f in frames)
    gaps = sorted(frames[i+1][0] - frames[i][0] for i in range(len(frames)-1))
    print(f"q{Q}/c{C} fb={w}x{h} frames={len(frames)} fps={len(frames)/d:.1f} "
          f"gap_med={gaps[len(gaps)//2]*1000:.0f}ms KB/frame={tot/len(frames)/1024:.1f} "
          f"KB/s={tot/d/1024:.0f} {filt_hist}")
else:
    print(f"q{Q}/c{C} frames={len(frames)} {filt_hist}")
