#!/usr/bin/env python3
"""_diag17_vnc_fps.py — Tight 客户端最小实现（修正 3 字节紧凑长度），只计时不解码。

RFB Tight rect: 12B header(x,y,w,h,enc) + control(1B, bit7=ext) + [ext control] +
  filter(低4位): 0/1/2=zlib(紧凑长度 1~3B) 9=JPEG(3B 大端长度) + payload
"""
import socket, struct, sys, time

HOST, PORT, DUR = sys.argv[1], int(sys.argv[2]), float(sys.argv[3]) if len(sys.argv) > 3 else 5.0

s = socket.create_connection((HOST, PORT), timeout=15)
s.setsockopt(socket.IPPROTO_TCP, socket.TCP_NODELAY, 1)

def recvn(n):
    buf = b""
    while len(buf) < n:
        c = s.recv(n - len(buf))
        if not c:
            raise EOFError("closed")
        buf += c
    return buf

def compact_len():
    """Tight 紧凑长度：7-bit 小端 varint（实测 x11vnc 0.9.16：0x82,0x23 -> 4482）。"""
    b0 = recvn(1)[0]
    if not (b0 & 0x80):
        return b0
    b1 = recvn(1)[0]
    v = (b0 & 0x7F) | ((b1 & 0x7F) << 7)
    if not (b1 & 0x80):
        return v
    b2 = recvn(1)[0]
    return v | (b2 << 14)

ver = recvn(12)
s.sendall(b"RFB 003.008\n")
ntypes = recvn(1)[0]
types = recvn(ntypes)
if 1 not in types:
    sys.exit(f"no None auth (offered {list(types)})")
s.sendall(bytes([1]))
s.sendall(b"\x01")                      # ClientInit shared
if struct.unpack(">I", recvn(4))[0] != 0:
    sys.exit("security failed")
si = recvn(24)
w, h = struct.unpack(">HH", si[:4])
name_len = struct.unpack(">I", si[20:24])[0]
name = recvn(name_len).decode("latin-1", "replace") if name_len else ""
print(f"server {w}x{h} name={name!r}")

# SetEncodings: Tight(7) 优先，退化 Raw(0)（保证能跳过）
encs = [7, 0]
s.sendall(struct.pack(">BxH", 2, len(encs)) + b"".join(struct.pack(">i", e) for e in encs))

def request():
    s.sendall(struct.pack(">BBHHHH", 3, 0, 0, 0, w, h))

request()
filt_hist = {}
frames = []
t0 = time.time()
s.settimeout(6)
while time.time() - t0 < DUR:
    mtype = recvn(1)[0]
    if mtype == 0:
        recvn(1)
        nrects = struct.unpack(">H", recvn(2))[0]
        ts = time.time()
        nbytes = 0
        for _ in range(nrects):
            x, y, rw, rh, enc = struct.unpack(">HHHHi", recvn(12))
            if enc == 7:
                ctrl = recvn(1)[0]
                if ctrl & 0x80:
                    maxb = (ctrl >> 4) & 0x07
                    tail = recvn(1)
                    for _ in range(maxb):
                        tail = recvn(1)
                    ctrl = tail[0]
                filt = ctrl & 0x0F
                if filt == 9:
                    ln = int.from_bytes(recvn(3), "big")
                elif filt == 1:  # palette: 先有调色板长度(紧凑) + RGB*N
                    pal = compact_len()
                    recvn(pal * 3)
                    ln = compact_len()
                else:  # 0=basic zlib / 2=gradient / 8=copy
                    ln = compact_len()
                recvn(ln)
                nbytes += ln
                filt_hist[filt] = filt_hist.get(filt, 0) + 1
            elif enc == 0:
                ln = rw * rh * 4
                recvn(ln)
                nbytes += ln
            else:
                sys.exit(f"unsupported encoding {enc}")
        frames.append((ts, nbytes, nrects))
        request()
    elif mtype == 1:
        recvn(5); _ = struct.unpack(">H", recvn(2)); recvn(6)
    elif mtype == 2:
        pass
    elif mtype == 3:
        recvn(3); ln = struct.unpack(">I", recvn(4))[0]; recvn(ln)
    else:
        sys.exit(f"unknown msg {mtype}")

if len(frames) >= 2:
    dur = frames[-1][0] - frames[0][0]
    gaps = sorted(frames[i+1][0] - frames[i][0] for i in range(len(frames)-1))
    total = sum(f[1] for f in frames)
    print(f"frames={len(frames)} fps={len(frames)/dur:.1f} gap_med={gaps[len(gaps)//2]*1000:.0f}ms "
          f"gap_p90={gaps[int(len(gaps)*0.9)]*1000:.0f}ms bytes/frame={total//len(frames)} "
          f"bitrate={total*8/dur/1e6:.2f}Mbps rects/frame={sum(f[2] for f in frames)/len(frames):.1f} filters={filt_hist}")
else:
    print(f"frames={len(frames)} (too few)")
