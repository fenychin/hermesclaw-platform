// server-only 桩模块（CJS 版）：smoke 脚本在 Node（非 Next RSC 上下文）中运行时替换之。
// tsx 的 CJS 加载器对 ESM 桩存在路径拼接缺陷，故提供 .cjs 版本供 require 路径使用。
module.exports = { __serverOnlyStub: true };
