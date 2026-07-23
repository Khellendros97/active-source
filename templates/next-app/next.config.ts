import type { NextConfig } from 'next';

// ACTIVESOURCE_BASE_PATH 由平台在构建/启动时注入（/apps/<artifactId>），
// 使静态资源与路由前缀与 AppHosting 反代一致；未注入时为空（独立运行）。
const config: NextConfig = { output: 'standalone', basePath: process.env.ACTIVESOURCE_BASE_PATH || '' };
export default config;
