#!/usr/bin/env node
/**
 * 兼容别名：2.6.0 起正式命令名是 dsh-purge-pro。
 * 老脚本、老文档、老习惯里的 dsh-purge-safe 继续可用 —— 直接执行主入口，
 * 不复制任何逻辑，避免两份 CLI 走偏。
 */
import "./dsh-purge-pro.js";