// 这个文件是命令行入口：只有被「node reapply-cli.js」直接执行时才重打补丁。
// 被 import 时什么都不做（审计、测试、打包脚本碰到它不会动宿主）。
import { pathToFileURL } from "node:url";
import { reapplyInstalled } from "./reapply.js";

const isMain = process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href;
if (isMain) {
  const result = await reapplyInstalled();
  process.stdout.write(`${JSON.stringify(result)}\n`);
  process.exit(result.ok ? 0 : 1);
}
