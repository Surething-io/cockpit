人们常碰到的 OpenCockpit 问题和怎么解决。按症状组织。

## Cockpit 启动不了

**`Error: listen EADDRINUSE: address already in use :::3457`**

另一个进程在用 3457 端口。要么：

- 停那个进程，或
- 让 Cockpit 用别的端口起：

```bash
cockpit --port 4000
```

**`Error: command not found: cockpit`**

npm 全局 bin 目录不在你的 `PATH` 上。找 npm 把全局 bin 放在哪(`npm bin -g` 在 npm 7+ 已经**移除**了,用下面这条):

```bash
npm config get prefix
```

输出比如 `/usr/local`,那么全局 bin 就在 `/usr/local/bin`(homebrew nvm 等情况会不同)。把那个目录加到你 shell profile(`~/.zshrc`、`~/.bashrc` 等)的 `PATH` 里。

**`Error: Node version is too old`**

Cockpit 需要 Node.js 22.19.0 或更新版本。用 `node -v` 检查，升级 Node 后重装 Cockpit。

## 远程访问与手机扫码

**顶栏没有二维码**

用手机也能访问的域名或内网地址打开桌面版。通过 `localhost` 或回环 IP 打开时，启用 IP 直连后也会显示二维码图标。如果版本还没有扫码入口，可以在手机上直接打开服务器地址的 `/m`。

**Android App 下载不了，或者装不上**

用手机自带的浏览器打开 [opencockpit.dev/android](https://opencockpit.dev/android) 下载。第一次安装要允许浏览器**安装未知应用**。其他情况见[手机 App](/zh/docs/get-started/phone-app/#常见问题)。

**有 iPhone App 吗？**

没有安装包，可以用 Safari 把 Cockpit **添加到主屏幕**，或者[自己构建](/zh/docs/get-started/phone-app/#在-iphone-上使用)。

**手机切到桌面版后，怎么切回去？**

在窄屏桌面版右下角点击 **手机版**，或直接打开服务器地址的 `/m`。

**通过域名访问时收到 `401` 或 `429`**

`401` 表示登录凭据缺失或无效，用当前令牌重新登录。同一 IP 连续输错 5 次后会收到 `429`，等待 `Retry-After` 指定的时间再重试。如果经过反代的多位访客一起收到 `429`，检查反代是否传递了各自的来源 IP。 [服务端部署](/zh/docs/get-started/server-deployment/) · [可信代理](/zh/docs/reference/cli/#共享令牌访问网关)

## Claude 不工作

**第一条消息发出去就报"未登录"**

Cockpit 不管 Claude 登录 —— 它用 `claude` CLI 自己的登录态。在终端跑一次 `claude` 完成登录，然后 Cockpit 里重试。

**昨天还行，今天说我没登录**

Claude session token 过期。再跑一次 `claude` 刷新。

## 气泡行为异常

**打开的网页出现在 Chrome 标签页里，而不是 Console 里**

这是有意的设计：网页在真实的 Chrome 标签页里打开（归在 **Cockpit** 分组下），所以带着你的登录状态，也不会被网站拒绝加载。浏览器气泡只用于本地 HTML 应用和文件预览。见 [浏览器](/zh/docs/console/browser/)。

**AI 操作不了标签页**

- 提示「OpenCockpit Bridge 未连接」：安装或重新加载 [Chrome 扩展](/zh/docs/console/chrome-extension/#安装)。
- 提示 "Waiting for the user to allow control"：那是你自己的标签页，在扩展小面板里回答（图标上显示 **?**）。
- 命令卡住或提到网站访问权限：把扩展的 **网站访问权限** 设为 **在所有网站上**。

**数据库气泡连不上**

检查连接字符串格式（见各数据库页：[PostgreSQL](/zh/docs/console/databases/#postgresql) / [MySQL](/zh/docs/console/databases/#mysql) / [Redis](/zh/docs/console/databases/#redis) / [Neo4j](/zh/docs/console/databases/#neo4j)）。密码里特殊字符 URL-encode（`@` → `%40`、`:` → `%3A` 等）。

**Ollama 气泡找不到模型**

你还没拉过。终端里：

```bash
ollama pull llama3.1
```

然后再创建 Ollama tab —— 模型选择器现在该列出它了。

## 文件与代码

**`Cmd+P` 没反应**

确认 Cockpit 窗口聚焦（不是你的编辑器）。如果你在 Notes 模态或设置里，`Cmd+P` 被劫持到别处；先关模态。

**保存文件(`Cmd+S`)没反应**

代码查看器默认只读。点工具栏上的 **Edit** 按钮切到编辑模式,然后 `Cmd+S` 才生效 —— 点文件内容区**不会**切换模式,要用按钮。

**Blame 视图对某些文件没数据**

文件太新（还没提交）或你不在 Git 仓库里。

## 设置与数据

**API key 存哪？**

在你机器上，靠 OS 文件权限保护 —— 和 SSH key 或 `~/.aws/credentials` 是一个模型。一切都在本地完成。

**我把设置弄坏了，怎么重置到默认？**

退出 Cockpit，然后：

```bash
rm -rf ~/.cockpit
```

下次启动会用默认值重建文件夹。要重新粘 API key。

**怎么把一切迁移到新机器？**

把 `~/.cockpit` 文件夹从旧机器拷到新机器（USB / scp / rsync 都行），在新机器上装 Cockpit，会话 / 收藏 / 定时任务 / API key 都跟着过来。

## 桌面 App

**macOS 提示 App 无法打开，或者"已损坏"**

你是用浏览器下载的 `.dmg` 或 `.zip`，而 App 没有代码签名。到**系统设置 → 隐私与安全性**点**仍要打开**，或者执行 `xattr -dr com.apple.quarantine /Applications/OpenCockpit.app`。用 `cockpit app install` 安装就不会出现这个提示。见[桌面 App](/zh/docs/get-started/desktop-app/#手动下载)。

**每次更新 Cockpit 都要更新 App 吗？**

不用。App 只是 Cockpit 的窗口，很少变动。只有某个 Cockpit 版本改动了 App 本身，它才会提示更新；其他时候执行 `cockpit update` 就够了。

**终端里能用 `cockpit`，App 却说没装**

App 读取的是登录 shell 的 `PATH`。检查 `$SHELL -ilc 'command -v cockpit'` 能不能输出路径；如果 shell 配置启动报错或超过十秒，App 会退回到最小的 `PATH`。

**有 Linux 版吗？App 能连服务器上的 Cockpit 吗？**

没有 Linux 版，可以把网页装成 [PWA](/zh/docs/get-started/quickstart/#或者装成网页应用pwa)。macOS 和 Windows 的 App 可以连接服务器和你的其他电脑，见[多台电脑](/zh/docs/get-started/desktop-app/#多台电脑)。

## 升级

**`cockpit update` 报 `EACCES`**

全局 npm install 需要 root 权限。要么：

```bash
sudo npm install -g @surething/cockpit@latest
```

要么一次性修好 npm 权限以后不用 sudo（搜 "npm EACCES fix"）。

**我想回滚到之前的版本**

```bash
npm install -g @surething/cockpit@<旧版本>
```

版本列表在 [npmjs.com/package/@surething/cockpit](https://www.npmjs.com/package/@surething/cockpit)。

## 性能

**大仓库上 Cockpit 感觉卡**

打开大项目（10k+ 文件）后头几秒是慢的 —— Cockpit 在给 Code Map 和 CodeGraph 建索引。后续操作快。一直慢的话提 issue 附仓库大小细节。

**浏览器气泡吃内存**

每个浏览器气泡（本地 HTML 应用或文件预览）是 Cockpit 页面里的一个 **iframe**。开 10 个气泡就是同一个 Cockpit 页面里 10 个 iframe 的开销。关掉不在用的气泡;[休眠机制](/zh/docs/console/browser/#气泡生命周期)会在气泡不可见 5 分钟后自动卸载 iframe 省内存,主动唤醒重新加载。

## 我的问题不在这

- **GitHub issue tracker**: [github.com/Surething-io/cockpit/issues](https://github.com/Surething-io/cockpit/issues)
- **特定功能问题**: 先查这个文档站对应页 —— 左侧栏覆盖了每个功能。

## 下一步

- [快速开始](/zh/docs/get-started/quickstart/) —— 安装、升级、卸载
