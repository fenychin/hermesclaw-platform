# -*- coding: utf-8 -*-
"""router-3000.conf 预览路由补丁（additive）：
1. server 块开启 underscores_in_headers on（源站读取 $http_x_hermes_preview 需要）
2. location / 增加 X-Hermes-Preview: blue|green 头分流到候选/活跃色；不带 header 仍走 app_pool
"""
p = "/etc/nginx/conf.d/router-3000.conf"
s = open(p, encoding="utf-8").read()

if "underscores_in_headers" not in s:
    anchor = "listen 0.0.0.0:3000;"
    assert anchor in s, "listen anchor missing"
    s = s.replace(anchor, anchor + "\n    underscores_in_headers on;", 1)

old = """    # 其余流量 → 活跃色 green（含 SSE/WS upgrade 支持）
    location / {
        proxy_pass http://app_pool;"""
new = """    # 其余流量 → 活跃色 green（含 SSE/WS upgrade 支持）
    # 2026-09-08 管理员公网预览（129 放行 X-Hermes-Preview 后）：
    # 带头 blue|green 路由到候选/活跃色，不带 header 仍走 app_pool，普通用户无感知
    location / {
        set $app_backend "app_pool";
        if ($http_x_hermes_preview = "blue") { set $app_backend "hermesclaw_blue"; }
        if ($http_x_hermes_preview = "green") { set $app_backend "hermesclaw_green"; }
        proxy_pass http://$app_backend;"""
assert old in s, "location / anchor missing"
s = s.replace(old, new, 1)

open(p, "w", encoding="utf-8").write(s)
print("PATCHED")
