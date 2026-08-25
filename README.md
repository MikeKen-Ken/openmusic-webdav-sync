<div align="center">

# OpenMusic Sync

**给 [qqovo.top](https://qqovo.top/) 用的收藏双向同步脚本**  
用你自己的 HTTPS WebDAV 文件，在多台设备之间安全合并收藏，尽量不丢歌。

[![version](https://img.shields.io/badge/脚本-v1.3.0-0f766e?style=flat-square)](./openmusic-webdav-sync.user.js)
[![license](https://img.shields.io/badge/许可-MIT-4d5f73?style=flat-square)](./LICENSE)

[安装脚本](./openmusic-webdav-sync.user.js) · [使用说明](#安装) · [为什么不会乱删歌](#为什么以前会丢歌)

</div>

---

## 你真正需要的文件

安装到浏览器里，**只需要这一个文件**：

| 文件 | 说明 |
|------|------|
| [`openmusic-webdav-sync.user.js`](./openmusic-webdav-sync.user.js) | 可直接安装的油猴脚本 |

仓库里其余文件是给开发/测试用的源码拆分，不是安装依赖：

| 路径 | 说明 |
|------|------|
| `src/` | 脚本头信息与页面逻辑 |
| `lib/sync-engine.mjs` | 合并与防丢歌规则（可单测） |
| `scripts/build.mjs` | 把上面两部分打成 `.user.js` |
| `test/` | 单元测试 |
| `LICENSE` | MIT 许可 |

## 功能一览

- **页面内 ♡ Sync 面板**：不再使用油猴右键菜单（`registerMenuCommand` 已移除）
- **安全合并**：日常用「同步」；「上传 / 下载」才会整侧覆盖
- **防丢歌**：站点返回不完整收藏列表时，不会当成大规模取消收藏
- **自动同步（可选）**：只同步你主动点收藏/取消收藏的变更
- **密码留在本机**：请用 WebDAV 专用应用密码，不要用主账号密码

## 安装

1. 安装 [Tampermonkey](https://www.tampermonkey.net/) 或 [Violentmonkey](https://violentmonkey.github.io/)
2. 打开本仓库的 [`openmusic-webdav-sync.user.js`](./openmusic-webdav-sync.user.js) 并确认安装
3. 打开 [qqovo.top](https://qqovo.top/)，点右下角 **♡ Sync**
4. 填写：
   - HTTPS **文件**地址（以 `.json` 结尾，不要填文件夹）
   - 专用 WebDAV 用户名
   - 应用专用密码
5. 跑通后，把脚本头里的 `@connect *` 改成你的 WebDAV 域名，例如 `@connect cloud.example.com`，再保存一次

> 日常请用 **同步**。  
> **上传** = 用本地覆盖远端；**下载** = 用远端覆盖本地。

## 工作原理

```text
  设备 A  ──列出 / 导入──►  qqovo.top
     │                         ▲
     │ 读写                    │
     ▼                         │
  WebDAV favourites.json  ──合并─┘
     ▲
     │
  设备 B  ──列出 / 导入──►  qqovo.top
```

1. 通过 Socket.IO 读取本机收藏（`list_favorites`）
2. 与 WebDAV 上的 JSON（条目 + 墓碑）按时间合并
3. 用 `If-Match` / `If-None-Match` 写回，避免互相覆盖打架
4. 再把结果写回网站（分块导入 / 取消收藏，失败会留到下次）

## 为什么以前会丢歌

旧逻辑把「某次 `list_favorites` 里少了的歌」一律当成「你主动删了」。  
一旦接口返回不完整列表，就会往 WebDAV 写墓碑，并同步删掉其他设备上的歌。

本版本的防护：

- 连续读取收藏列表 2～3 次，再取并集
- 列表突然大幅变少 → 视为不可信，不推断删除
- **自动同步**只删除你明确点过「取消收藏」的歌
- 手动点 **同步** 时，仅在列表可信时才推断少量删除
- 导入分块重试；没导完的歌仍留在 WebDAV，下次继续

## 开发

```bash
npm test    # 跑合并逻辑测试
npm run build   # 重新生成 openmusic-webdav-sync.user.js
```

## 安全建议

- 使用**专用** WebDAV 账号和应用密码
- 远端文件里只有收藏列表，不要放任何敏感信息
- 脚本只允许 HTTPS WebDAV
- 配置成功后收紧 `@connect`，限制只能访问你的网盘域名

## 许可

MIT。随便用、随便改；WebDAV 密码请自己保管好。
