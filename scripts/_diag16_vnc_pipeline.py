#!/usr/bin/env bash
# _diag16_vnc_pipeline.py — 服务器侧 VNC 帧管线测量（Tight 客户端最小实现，只计时不解码）
# 用法：python3 _diag16_vnc_pipeline.py <host> <port> <seconds>
# 输出：帧到达间隔、每帧字节、总比特率
import socket, struct, sys, time

HOST = sys.argv[1]; PORT = int(sys.argv[2]); DUR = float(sys.argv[3]) if len(sys.argv) > 3 else 6.0

s = socket.create_connection((HOST, PORT), timeout=10)
s.setsockopt(socket.IPPROTO_TCP, socket.TCP_NODELAY, 1)

def recvn(n):
    buf = b""
    while len(buf) < n:
        c = s.recv(n - len(buf))
        if not c: raise EOFError("closed")
        buf += c
    return buf

ver = recvn(12)
s.sendall(b"RFB 003.008\n")
n = recvn(1)[0]
types = recvn(n)
if 1 not in types:
    sys.exit(f"no None auth (offered={list(types)})")
s.sendall(bytes([1]))
s.sendall(b"\x01")  # ClientInit shared=1
secres = struct.unpack(">I", recvn(4))[0]  # 3.8 SecurityResult
if secres != 0:
    sys.exit(f"security failed {secres}")
si = recvn(24)
w, h = struct.unpack(">HH", si[:4])
print(f"server {w}x{h}")

# SetEncodings: Tight(7) + quality pseudo(-23=0xFFFFFFE9? ) 简化：只 Tight + DesktopSize
def i32(v): return struct.pack(">i", v)
encs = [7]  # Tight
s.sendall(struct.pack(">BxH", 2, len(encs)) + b"".join(i32(e) for e in encs))

s.settimeout(5)
frames = []          # (t, total_bytes, nrects)
t_start = time.time()
last_req = 0.0

def request():
    global last_req
    s.sendall(struct.pack(">BBHHHH", 3, 0, 0, 0, w, h))
    last_req = time.time()

request()
while time.time() - t_start < DUR:
    mtype = recvn(1)[0]
    if mtype == 0:  # FramebufferUpdate
        recvn(1)
        nrects = struct.unpack(">H", recvn(2))[0]
        t = time.time()
        bytes_total = 0
        ok = True
        for _ in range(nrects):
            x, y, rw, rh, enc = struct.unpack(">HHHHi", recvn(12))
            if enc != 7:
                ok = False
                break
            ctrl = recvn(1)[0]
            if ctrl & 0x80:
                extra = ((ctrl >> 4) & 0x0F) + 1
                ctrl2 = recvn(extra)
                ctrl = ctrl2[-1] if isinstance(ctrl2, bytes) else ctrl
            filt = ctrl & 0x0F
            if filt == 9:
                ln = int.from_bytes(recvn(3), "big")
            elif filt in (0, 1, 2, 3, 4, 5, 6, 7, 8):
                b0 = recvn(1)[0]
                if b0 & 0x80:
                    ln = ((b0 & 0x7F) << 8) | (recvn(1)[0] & 0xFF)
                    if ln & 0x4000:
                        ln = ((ln & 0x3FFF) << 8) | (recvn(1)[0] & 0xFF)
                else:
                    ln = b0
            else:
                ok = False; break
            recvn(ln)
            bytes_total += ln
        if not ok:
            print("unsupported encoding/filter, abort measurement"); break
        frames.append((t, bytes_total, nrects))
        request()
    elif mtype == 1:  # SetColourMapEntries
        recvn(1); _ = struct.unpack(">HH", recvn(4)); _ = recvn(6)
    elif mtype == 2:  # Bell
        pass
    elif mtype == 3:  # ServerCutText
        recvn(3); ln = struct.unpack(">I", recvn(4))[0]; recvn(ln)
    else:
        print("unknown msg", mtype); break

if len(frames) >= 2:
    gaps = [frames[i+1][0] - frames[i][0] for i in range(len(frames)-1)]
    total_b = sum(f[1] for f in frames)
    dur = frames[-1][0] - frames[0][0]
    gaps_sorted = sorted(gaps)
    med = gaps_sorted[len(gaps_sorted)//2]
    print(f"frames={len(frames)} dur={dur:.2f}s fps={len(frames)/dur:.1f} "
          f"gap_med={med*1000:.0f}ms gap_p90={gaps_sorted[int(len(gaps_sorted)*0.9)]*1000:.0f}ms "
          f"bytes/frame_avg={total_b//max(1,len(frames))} bitrate={total_b*8/dur/1e6:.2f} Mbps")
else:
    print(f"frames={len(frames)} (too few to analyze)")
