在 Ubuntu 服务器上用 systemd 常驻运行 OpenCockpit，通过 Tailscale 访问。项目文件、终端和 Agent 进程都在服务器上运行。

如果 Cockpit 跑在自己的电脑上，见 [本机远程访问](/zh/docs/get-started/remote-access/)。

## 安装

准备 Ubuntu、[Node.js 22.19.0 或更新版本](https://nodejs.org/en/download)、npm、Git 和 OpenSSL。把 Node 和 npm 安装在系统级路径，确保 systemd 的服务账户也能运行它们。

```bash
sudo node -v
sudo npm install -g @surething/cockpit
command -v cockpit
cockpit -v
```

创建专用账户和工作目录。示例使用 `/home/opencockpit/projects`。

```bash
id -u opencockpit >/dev/null 2>&1 || sudo useradd --create-home --shell /bin/bash opencockpit
sudo -u opencockpit -H mkdir -p /home/opencockpit/projects
sudo -u opencockpit -H node -v
```

在这个账户下完成所用 Agent 的登录或配置，并把项目放在该账户可访问的目录。会话、设置和凭据默认保存在 `/home/opencockpit/.cockpit`。共享 Token 的持有者可以使用该账户的终端并访问同一套项目和会话。 [AI 引擎](/zh/docs/agent/engines/)

## 接入 Tailscale

按官方说明在服务器上安装 Tailscale，运行以下命令并完成登录。管理员电脑和手机加入同一个 Tailnet。 [在 Linux 上安装 Tailscale](https://tailscale.com/docs/install/linux)

```bash
sudo tailscale up
tailscale ip -4
```

在 Tailscale 的 DNS 设置中启用 MagicDNS 和 HTTPS 证书，然后授权 Cockpit 服务账户管理本机 `tailscaled`。 [HTTPS 证书](https://tailscale.com/docs/how-to/set-up-https-certificates) · [Tailscale CLI](https://tailscale.com/docs/reference/tailscale-cli#set)

```bash
sudo tailscale set --operator=opencockpit
```

在 Tailnet 访问策略中，允许需要使用 Cockpit 的设备访问服务器所选入口的 TCP 端口。HTTPS 端口以部署后查询的地址为准，IP 直连使用 `3457`。Cockpit 的主监听地址保持为 `127.0.0.1:3457`。 [Tailscale 访问控制](https://tailscale.com/docs/features/access-control)

## 配置 systemd

创建仅管理员可读的环境文件。下面的命令只在文件不存在时生成 Token。

```bash
sudo install -d -m 0750 /etc/opencockpit
sudo sh -ec '
  umask 077
  if [ ! -e /etc/opencockpit/access.env ]; then
    token=$(openssl rand -hex 32)
    printf "COCKPIT_TOKEN=%s\n" "$token" > /etc/opencockpit/access.env
  fi
'
```

在首次启动前，为服务账户保存 Tailscale DNS 开启状态。以下命令只在配置文件不存在时写入。如果服务设置了 `COCKPIT_HOME`，将 `config_dir` 指向同一个目录。

```bash
sudo -u opencockpit -H sh -ec '
  umask 077
  config_dir="$HOME/.cockpit"
  mkdir -p "$config_dir"
  if [ ! -e "$config_dir/tailscale-dns.json" ]; then
    printf "%s\n" "{\"enabled\":true}" > "$config_dir/tailscale-dns.json"
  fi
'
```

用 `sudoedit /etc/systemd/system/opencockpit.service` 创建服务文件。把 `ExecStart` 里的路径替换成 `command -v cockpit` 返回的系统级绝对路径。

```ini
[Unit]
Description=OpenCockpit
After=network-online.target tailscaled.service
Wants=network-online.target tailscaled.service

[Service]
User=opencockpit
WorkingDirectory=/home/opencockpit/projects
Environment=COCKPIT_HOST=127.0.0.1
EnvironmentFile=/etc/opencockpit/access.env
ExecStart=/usr/local/bin/cockpit --port 3457 --no-open
Restart=on-failure

[Install]
WantedBy=multi-user.target
```

启动服务并检查本机健康端点。Cockpit 首次启动和以后重启时都会读取已保存的设置，加载访问令牌后自动开启 Tailscale DNS。

```bash
sudo systemctl daemon-reload
sudo systemctl enable --now opencockpit
sudo systemctl status opencockpit
curl -fsS http://127.0.0.1:3457/api/health
```

在服务器上查询已启动的 HTTPS 地址。若显示 `starting`，稍等片刻再查询。服务日志可通过 `sudo journalctl -u opencockpit -n 100 --no-pager` 查看。

```bash
node --input-type=module -e '
  const response = await fetch("http://127.0.0.1:3457/api/tailscale-serve");
  if (!response.ok) throw new Error(`HTTP ${response.status}`);
  const { url, state } = await response.json();
  console.log(url ?? state);
'
```

此部署由 `/etc/opencockpit/access.env` 管理 `COCKPIT_TOKEN`，它优先于 Cockpit 设置里保存的令牌。更换时用 `sudoedit` 更新这个文件，再运行 `sudo systemctl restart opencockpit`。远程设备需要用新令牌重新登录。使用下文的受管更新器时，两个服务都要加载同一个新令牌。

### 可选：通过 SSH 隧道管理设置

需要在浏览器里查看在线设备、配置 Tailscale IP 直连或查看二维码时，可以从管理员电脑建立端口转发。用有 SSH 权限的账号和服务器的 Tailscale IP 替换示例值，并确认服务器允许本地端口转发。 [通过 Tailscale 访问 SSH](https://tailscale.com/docs/reference/ssh-over-tailscale)

```bash
ssh -N -L 127.0.0.1:13457:127.0.0.1:3457 admin@100.101.102.103
```

保持 SSH 连接，在浏览器打开 `http://127.0.0.1:13457`，进入 **设置 → 远程访问**。要开启 Tailscale IP 直连，选择 `tailscale ip -4` 显示的服务器地址并点 **开启 IP 直连**。

## 手机访问

在另一台已加入 Tailnet 的设备上，用部署后查到的地址或设置中显示的地址检查 `/api/health`。以下以 HTTPS 域名为例，把地址替换成你的实际地址并保留端口。未登录时应返回 `401`。

```bash
curl -sS -o /dev/null -w '%{http_code}\n' https://cockpit.example-tailnet.ts.net/api/health
```

首次登录时，在浏览器打开 `https://实际域名/?token=你的访问令牌`，有端口时一并带上。令牌来自服务的 `/etc/opencockpit/access.env`。登录后打开会话确认实时输出可用。在电脑浏览器通过同一个 Tailscale 地址登录后，项目顶栏的 **在手机上打开** 可以直接分享当前会话。 [手机客户端和扫码说明](/zh/docs/get-started/remote-access/#手机扫码与在线设备)

迁移已有部署时，先验证 Tailscale 入口，再停用旧入口，并用一台未连接 Tailnet 的设备检查旧地址是否已无法访问。

## 升级与回滚

先用 `cockpit -v` 记下原版本，备份服务账户的 `~/.cockpit`。系统服务通过 systemd 停止和启动，npm 使用与首次安装相同的全局路径。

```bash
sudo systemctl stop opencockpit
sudo npm install -g @surething/cockpit@latest && sudo systemctl start opencockpit
```

升级后检查 `systemctl status`、本机健康端点和 Tailscale 入口的登录。需要回滚时，将下面的 `PREVIOUS_VERSION` 替换成之前记下的版本，并沿用服务的 `/etc/opencockpit/access.env`。启动后分别验证 Tailscale 入口的未登录和已登录请求。

```bash
sudo systemctl stop opencockpit
sudo npm install -g @surething/cockpit@PREVIOUS_VERSION && sudo systemctl start opencockpit
```

### 受管安装的网页更新

如果 Cockpit 和更新器分别由用户级 systemd 服务运行，可以用 npm 包附带的
`bin/managed-npm-updater.mjs`，复用 Cockpit 已安装的 Node，并使用 Ubuntu 自带的
GNU tar。更新器会在新目录中准备 npm 正式版，然后重启 Cockpit 并检查新版本。
健康检查失败时会恢复上一版。

安装目录由服务账户持有，通过 `COCKPIT_INSTALL_BASE` 指定，默认为
`~/.local/share/opencockpit-server`。目录下要有存放版本的 `releases/`，
以及指向当前版本的 `current` 符号链接。Cockpit 服务通过 `current/bin/cockpit`
启动。新建受管安装时，以服务账户执行以下命令。已有受管安装可以沿用原目录。

```bash
managed_root="$HOME/.local/share/opencockpit-server"
install -d -m 0700 "$managed_root/releases"
release=$(mktemp -d "$managed_root/releases/initial.XXXXXX")
npm install -g --prefix "$release" --include=optional @surething/cockpit@latest &&
  ln -s "$release" "$managed_root/current"
```

将用户级 `opencockpit.service` 的启动命令设为 `current/bin/cockpit` 的绝对路径，
并加上 `--port 3457 --no-open`。从同一 npm 版本的 `lib/node_modules/@surething/cockpit/bin/` 复制
`managed-npm-updater.mjs`、`update-control.mjs` 和 `instanceLock.mjs` 到 `releases/` 以外的同一个
固定目录。更新服务的 `ExecStart` 设为
`/绝对路径/node /绝对路径/managed-npm-updater.mjs`。网页更新会切换应用版本。
要升级独立更新器，先等正在进行的更新完成，再从目标 npm 版本同时替换这三个
文件并重启更新服务。两个服务使用相同的 `COCKPIT_TOKEN` 和绝对
`COCKPIT_HOME`。更新器的 `COCKPIT_UPDATE_ORIGIN` 填部署后查到的 Tailscale HTTPS 源地址，格式为 `https://域名`，有端口时一并填写。
更新器默认使用 `ExecStart` 中的 Node 和同目录下的 npm，可通过
`COCKPIT_NODE` 指定其他 Node 路径。

从 Tailscale HTTPS 入口登录后可在网页发起更新。Cockpit 使用安装目录里的私有 Unix 套接字提交任务。通过 Tailnet 内的 SSH 执行 `current/bin/cockpit update` 也会使用同一更新服务，即使 Cockpit 本身已停止。
网页会显示下载进度。只要安装包数据持续到达，下载就可以继续。连续 90 秒未收到数据时，更新器会停止下载。

更新器为 npm 的用户配置和全局配置使用不同路径。每次更新都会向 npm 查询依赖版本，已下载过的包文件仍从缓存读取。
更新日志位于服务账户的 `~/.cockpit/logs/updater.log`，或 `COCKPIT_HOME` 下
的对应路径。

手动恢复时，先检查该日志和用户级服务状态，停止 Cockpit，把 `current`
指回保留的上一版，再启动同一个用户级服务。

遇到启动或访问错误，可按状态码排查。 [常见问题与排查](/zh/docs/reference/faq/)
