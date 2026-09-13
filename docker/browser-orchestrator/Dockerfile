# Browser Orchestrator —— per-profile 浏览器容器编排服务
# 极简镜像：node:20-alpine + dockerode，无构建产物（构建 < 1 分钟，不触发 next build）
# 安全：运行时挂载 /var/run/docker.sock（compose 定义），自身 128M 内存上限 + no-new-privileges
FROM node:20-alpine

WORKDIR /app

# 先拷 package.json 利用层缓存
COPY package.json ./
RUN npm install --omit=dev && npm cache clean --force

COPY index.js ./

# 8090 仅 docker 内网（compose 用 expose，不映射宿主机）
EXPOSE 8090

# 行缓冲日志（非 TTY 下 Node stdout 默认块缓冲，排查时看不到实时日志）
ENV NODE_OPTIONS=--unhandled-rejections=strict

CMD ["node", "index.js"]
