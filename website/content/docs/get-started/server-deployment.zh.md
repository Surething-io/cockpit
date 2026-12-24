在 Ubuntu 服务器上用 systemd 常驻运行 OpenCockpit，通过 Tailscale 访问。项目文件、终端和 Agent 进程都在服务器上运行。

如果 Cockpit 跑在自己的电脑上，见 [本机远程访问](/zh/docs/get-started/remote-access/)。

## 安装

准备 Ubuntu、[Node.js 22.19.0 或更新版本](https://nodejs.org/en/download)、npm、Git 和 OpenSSL。把 Node 和 npm 安装在系统级路径，确保服务账户也能运行它们。

创建专用账户，把 Cockpit 装在它的主目录里。安装文件归这个账户所有，Cockpit 才能更新自己。`enable-linger` 让它的服务在没有人登录时也保持运行。

```bash
sudo useradd --create-home --shell /bin/bash opencockpit
sudo loginctl enable-linger opencockpit
sudo -u opencockpit -H sh -ec '
  cd
  mkdir -p projects
  npm config set prefix "$HOME/.local"
  npm install -g @surething/cockpit
  .local/bin/cockpit -v
'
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

创建仅服务账户可读的环境文件。下面的命令只在文件不存在时生成 Token。

```bash
sudo -u opencockpit -H sh -ec '
  umask 077
  mkdir -p "$HOME/.config/opencockpit" "$HOME/.config/systemd/user"
  if [ ! -e "$HOME/.config/opencockpit/access.env" ]; then
    token=$(openssl rand -hex 32)
    printf "COCKPIT_TOKEN=%s\n" "$token" > "$HOME/.config/opencockpit/access.env"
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

用 `sudo -u opencockpit -H nano /home/opencockpit/.config/systemd/user/opencockpit.service` 创建服务文件。如果 Node 不在 `/usr/local/bin` 或 `/usr/bin`，加一行 `Environment=PATH=/node所在目录/bin:/usr/local/bin:/usr/bin:/bin`。

```ini
[Unit]
Description=OpenCockpit

[Service]
WorkingDirectory=%h/projects
Environment=COCKPIT_HOST=127.0.0.1
EnvironmentFile=%h/.config/opencockpit/access.env
ExecStart=%h/.local/bin/cockpit --port 3457 --no-open
Restart=on-failure

[Install]
WantedBy=default.target
```

启动服务并检查本机健康端点。Cockpit 首次启动和以后重启时都会读取已保存的设置，加载访问令牌后自动开启 Tailscale DNS。

```bash
sudo systemctl --user -M opencockpit@ daemon-reload
sudo systemctl --user -M opencockpit@ enable --now opencockpit
sudo systemctl --user -M opencockpit@ status opencockpit
curl -fsS http://127.0.0.1:3457/api/health
```

在服务器上查询已启动的 HTTPS 地址。若显示 `starting`，稍等片刻再查询。服务日志可通过 `sudo journalctl _SYSTEMD_USER_UNIT=opencockpit.service -n 100 --no-pager` 查看。

```bash
node --input-type=module -e '
  const response = await fetch("http://127.0.0.1:3457/api/tailscale-serve");
  if (!response.ok) throw new Error(`HTTP ${response.status}`);
  const { url, state } = await response.json();
  console.log(url ?? state);
'
```

此部署由 `/home/opencockpit/.config/opencockpit/access.env` 管理 `COCKPIT_TOKEN`，它优先于 Cockpit 设置里保存的令牌。更换时编辑这个文件，再运行 `sudo systemctl --user -M opencockpit@ restart opencockpit`。远程设备需要用新令牌重新登录。

### 可选：通过 SSH 隧道管理设置

需要在浏览器里查看在线设备、配置 Tailscale IP 直连或查看二维码时，可以从管理员电脑建立端口转发。用有 SSH 权限的账号和服务器的 Tailscale IP 替换示例值，并确认服务器允许本地端口转发。 [通过 Tailscale 访问 SSH](https://tailscale.com/docs/reference/ssh-over-tailscale)

```bash
ssh -N -L 127.0.0.1:13457:127.0.0.1:3457 admin@100.101.102.103
```

保持 SSH 连接，在浏览器打开 `http://127.0.0.1:13457`，进入 **设置 → 远程访问**。要开启 Tailscale IP 直连，选择 `tailscale ip -4` 显示的服务器地址并点 **开启 IP 直连**。

### 使用已有的 Codex 和 Claude 历史

如果要让服务账号使用自己主目录之外的 Agent 数据，在服务文件的 `[Service]` 部分设置对应目录，必须写绝对路径：

```ini
Environment=CODEX_HOME=/home/alice/.codex
Environment=CLAUDE_CONFIG_DIR=/home/alice/.claude
```

Cockpit 会把这些设置传给 Agent 子进程和控制台里的命令，并从 `CODEX_HOME/sessions` 和 `CLAUDE_CONFIG_DIR/projects` 读取历史。没有设置时，默认使用服务账号主目录下的 `.codex` 和 `.claude`。Cockpit 自己的数据目录不变。

这些设置不会改变运行服务的系统用户。查看历史需要给服务账号目录的进入权限和会话文件的读取权限；继续会话还需要 Agent 数据的写入权限和可用的登录凭据。共享整个目录可能让服务账号读到你的登录凭据，所以只对信任的服务这样做，也不要把凭据设为所有人可读。改完服务文件后，运行 `sudo systemctl --user -M opencockpit@ daemon-reload` 和 `sudo systemctl --user -M opencockpit@ restart opencockpit`。

在 Cockpit 里编辑会话（例如删除一轮对话）时，会用一个新文件替换原来的会话文件，新文件属于服务账号。原用户可能因此打不开这条会话，需要改回文件属主。要避免这种情况，让 Cockpit 和 Agent 使用同一个系统用户运行，或设置默认 ACL，让两个用户都有权限。

## 手机访问

在另一台已加入 Tailnet 的设备上，用部署后查到的地址或设置中显示的地址检查 `/api/health`。以下以 HTTPS 域名为例，把地址替换成你的实际地址并保留端口。未登录时应返回 `401`。

```bash
curl -sS -o /dev/null -w '%{http_code}\n' https://cockpit.example-tailnet.ts.net/api/health
```

首次登录时，在浏览器打开 `https://实际域名/?token=你的访问令牌`，有端口时一并带上。令牌在 `/home/opencockpit/.config/opencockpit/access.env` 里。登录后打开会话确认实时输出可用。在电脑浏览器通过同一个 Tailscale 地址登录后，项目顶栏的 **在手机上打开** 可以直接分享当前会话。 [手机客户端和扫码说明](/zh/docs/get-started/remote-access/#手机扫码与在线设备)

迁移已有部署时，先验证 Tailscale 入口，再停用旧入口，并用一台未连接 Tailnet 的设备检查旧地址是否已无法访问。

## 升级与回滚

有新版本时，侧边栏的版本号会提示。点开它就能更新，任何已登录的浏览器都可以，远程访问也一样。npm 安装期间 Cockpit 会停止，通常需要几分钟，连接 npm 源较慢时会更久，装好后由 systemd 启动新版。如果新版启动不了，会自动装回原来的版本。终端、正在运行的 Agent 等都会随重启结束。

通过 SSH 运行这条命令，效果相同：

```bash
sudo -u opencockpit -H /home/opencockpit/.local/bin/cockpit update
```

更新日志在 `/home/opencockpit/.cockpit/logs/updater.log`。

需要手动安装指定版本时（例如退回旧版），把 `VERSION` 换成版本号：

```bash
sudo systemctl --user -M opencockpit@ stop opencockpit
sudo -u opencockpit -H sh -ec 'cd; npm install -g @surething/cockpit@VERSION'
sudo systemctl --user -M opencockpit@ start opencockpit
```

### 系统级服务或用 `sudo npm` 安装的

网页更新和 `cockpit update` 都会直接拒绝，不做任何改动，因为 Cockpit 既不能替换这些文件，也不能重启这个服务。通过 SSH 依次运行 `sudo systemctl stop opencockpit`、`sudo npm install -g @surething/cockpit@latest`、`sudo systemctl start opencockpit` 升级，或者改用上面的部署方式。会话和设置仍在 `~/.cockpit`。

遇到启动或访问错误，可按状态码排查。 [常见问题与排查](/zh/docs/reference/faq/)
