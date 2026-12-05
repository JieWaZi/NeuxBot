import { readFile, stat } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

const entryBudgetBytes = 500_000;
const startupBudgetBytes = 4_500_000;
const nativePlatformKey = "src/platform/index.ts";
const webHostKey = "src/web-application.tsx";
const workspaceKey = "../packages/frontend/src/app/workspace.tsx";
const queryClientKey = "../packages/frontend/src/app/workspace-query-client.ts";
const welcomeKeys = [
  "../packages/frontend/src/shared/companion/companion-avatar.tsx",
  "../vendor/elastic-mesh/renderer.js",
  "../packages/frontend/src/app/welcome/elastic-logo.tsx",
];

/** 使用 Vite 生成的真实依赖图，避免正则漏掉压缩后的静态导入。 */
export async function readStartupAssets(dist, host = "native") {
  const manifest = JSON.parse(
    await readFile(path.join(dist, ".vite/manifest.json"), "utf8"),
  );
  const entry = manifest["index.html"];
  if (!entry?.isEntry) throw new Error("未找到生产构建入口脚本");
  const platformKey = host === "web" ? webHostKey : nativePlatformKey;
  if (!entry.dynamicImports?.includes(platformKey))
    throw new Error("未找到启动时等待的宿主入口");
  const bootstrap = host === "web" ? manifest[webHostKey] : entry;
  if (
    !manifest[workspaceKey] ||
    !bootstrap?.dynamicImports?.includes(workspaceKey)
  )
    throw new Error("未找到启动时等待的工作台入口");

  const queryClient = manifest[queryClientKey];
  // Rolldown 可为同一模块生成门面，宿主直接等待其中的实现块。
  const queryClientEntry = bootstrap.dynamicImports?.find(
    (key) => key === queryClientKey || queryClient?.imports?.includes(key),
  );
  if (!queryClient || !queryClientEntry)
    throw new Error("未找到启动时等待的工作台查询入口");

  function collect(key, files) {
    const chunk = manifest[key];
    if (!chunk) throw new Error(`构建清单缺少依赖：${key}`);
    if (files.has(chunk.file)) return;
    files.add(chunk.file);
    for (const imported of chunk.imports ?? []) collect(imported, files);
  }

  const entryFiles = new Set();
  collect("index.html", entryFiles);
  const startupFiles = new Set(entryFiles);
  // main.tsx 在渲染工作台前 await 此动态入口，它也属于真实启动成本。
  collect(workspaceKey, startupFiles);
  collect(queryClientEntry, startupFiles);
  collect(platformKey, startupFiles);
  // 欢迎完成前会预热的渲染代码同样属于启动成本，不能因动态导入漏记。
  for (const key of welcomeKeys) collect(key, startupFiles);
  // 正文和复制功能在首屏可用，公式排版与语法引擎需保留独立加载边界。
  for (const name of ["katex.tsx", "highlight.ts"]) {
    const key = `../packages/frontend/src/shared/markdown/${name}`;
    const chunk = manifest[key];
    if (!chunk?.isDynamicEntry || startupFiles.has(chunk.file))
      throw new Error(`工作台启动提前加载 Markdown 模块：${name}`);
  }
  const sizes = await Promise.all(
    Array.from(startupFiles, async (file) => ({
      file,
      size: (await stat(path.join(dist, file))).size,
    })),
  );
  return {
    entryBytes: sizes.reduce(
      (total, asset) => total + (entryFiles.has(asset.file) ? asset.size : 0),
      0,
    ),
    startupBytes: sizes.reduce((total, asset) => total + asset.size, 0),
    startupFiles: sizes,
  };
}

async function checkBudget() {
  const repositoryRoot = path.resolve(
    path.dirname(fileURLToPath(import.meta.url)),
    "..",
  );
  const host = process.argv.includes("--web") ? "web" : "native";
  const name = host === "web" ? "Web" : "桌面端";
  const assets = await readStartupAssets(
    path.join(repositoryRoot, host === "web" ? "web/dist" : "desktop/dist"),
    host,
  );
  console.log(`${name}入口静态 JS：${assets.entryBytes} bytes`);
  console.log(
    `${name}工作台启动 JS：${assets.startupBytes} bytes（${assets.startupFiles.length} 个文件）`,
  );
  for (const asset of assets.startupFiles
    .sort((left, right) => right.size - left.size)
    .slice(0, 10)) {
    console.log(`  ${asset.size} bytes  ${asset.file}`);
  }
  if (
    host === "native" &&
    (assets.entryBytes > entryBudgetBytes ||
      assets.startupBytes > startupBudgetBytes)
  ) {
    throw new Error(`${name}启动 JS 超出预算`);
  }
}

if (
  process.argv[1] &&
  path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)
) {
  await checkBudget();
}
