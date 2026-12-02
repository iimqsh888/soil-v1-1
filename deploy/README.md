# 在现有域名下部署 SOILS

默认访问路径是 `https://现有域名/soils/`，可按实际情况替换。网站使用已有 HTTPS 虚拟主机并直接提供静态文件。官网公开内容在 `site/dist/`，该目录中已有 BSC 主网清单、ABI、钱包交互和 Agent Skill。服务器只需提供静态文件，Node.js 用于在开发环境编译合约和运行测试。

## 发布

先检查现有站点是否已使用 `/soils`。若该路径已占用，为本项目选择一个其他路径并同步修改配置片段。网站内部链接和资源使用相对路径，访问目录需带尾斜杠。

将仓库克隆到部署工作目录，在仓库根目录执行：

```sh
release_id=$(git rev-parse HEAD)
release_dir="/var/www/soils/releases/$release_id"
sudo mkdir -p /var/www/soils/releases
if sudo test -e "$release_dir"; then
  echo "Release already exists: $release_dir"
else
  staged=$(sudo mktemp -d /var/www/soils/releases/.staged.XXXXXXXX)
  sudo cp -a site/dist/. "$staged/"
  sudo chmod -R a+rX "$staged"
  sudo chmod 0755 "$staged"
  sudo mv -T "$staged" "$release_dir"
fi
```

预先记录 `readlink /var/www/soils/current` 以备回滚。确认 `current` 是项目软链接或尚不存在后，再原子切换：

```sh
if sudo test -e /var/www/soils/current && ! sudo test -L /var/www/soils/current; then
  echo "Existing current is not a symbolic link. Inspect it before switching." >&2
  exit 1
fi
link_stage=$(sudo mktemp -d /var/www/soils/.switch.XXXXXXXX)
sudo ln -s "$release_dir" "$link_stage/current"
sudo mv -Tf "$link_stage/current" /var/www/soils/current
sudo rmdir "$link_stage"
```

## 在现有站点挂载

- Nginx：将 `nginx-soils.conf` 中两个 location 放进现有 HTTPS 的 server 块。运行 `sudo nginx -t` 通过后，执行 `sudo systemctl reload nginx`。
- Caddy：将 `caddy-soils.caddy` 中的路由放进现有站点的 route 块并置于兜底处理之前。按服务器实际配置路径运行 `caddy validate`，通过后重载 Caddy。

保留现有站点、证书和服务配置。这个路径与已有网站共用 TLS。若今后让 `soils.cc` 作为独立域名访问，可用专门的虚拟主机直接提供同一个静态目录。

## 验证与回滚

部署前记录现有首页和主要路径的 HTTP 状态。部署后检查原路径和 SOILS 入口：

- `/soils` 应跳转至 `/soils/`。
- `/soils/`、`/soils/app.js`、`/soils/deployment.json`、`/soils/skill.md`、`/soils/abi/SoilAge.json` 应返回 HTTP 200。
- 钱包连接使用已有的 BSC 主网部署清单。浏览器可先验证只读信息，链上写操作由钱包用户签名。
- 回滚时将 `current` 原子切回前一发布目录。若需要撤销路径挂载，移除新增配置片段并在配置检查通过后重载。

`wallet-ui/` 是历史版本的主网部署签名页源码，留作部署复现。官网使用上述已部署的主网合约地址，部署官网本身只需发布 `site/dist/`。
