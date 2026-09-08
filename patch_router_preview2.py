# -*- coding: utf-8 -*-
"""router-3000.conf 预览路由补丁（additive 第 2 步）：
将 /api/notification-channels 与 /api/schedules 两个硬编码切流点改为
X-Hermes-Preview 头分流（blue→3002 / green→3001），不带 header 仍走 3001。
"""
p = "/etc/nginx/conf.d/router-3000.conf"
s = open(p, encoding="utf-8").read()

repls = [
    (
        """    location ^~ /api/notification-channels {
        proxy_pass http://127.0.0.1:3001;""",
        """    location ^~ /api/notification-channels {
        set $api_backend "127.0.0.1:3001";
        if ($http_x_hermes_preview = "blue") { set $api_backend "127.0.0.1:3002"; }
        if ($http_x_hermes_preview = "green") { set $api_backend "127.0.0.1:3001"; }
        proxy_pass http://$api_backend;""",
    ),
    (
        """    location ^~ /api/schedules {
        proxy_pass http://127.0.0.1:3001;""",
        """    location ^~ /api/schedules {
        set $api_backend "127.0.0.1:3001";
        if ($http_x_hermes_preview = "blue") { set $api_backend "127.0.0.1:3002"; }
        if ($http_x_hermes_preview = "green") { set $api_backend "127.0.0.1:3001"; }
        proxy_pass http://$api_backend;""",
    ),
]

for old, new in repls:
    assert old in s, "anchor missing: " + old[:60]
    s = s.replace(old, new, 1)

open(p, "w", encoding="utf-8").write(s)
print("PATCHED2")
