# OpenMusic Sync

<p align="center">
  <img src="./icon.png" width="128" height="128" alt="OpenMusic Sync">
</p>

基于 WebDAV 的 [qqovo.top](https://qqovo.top/)（OpenMusic）收藏双向同步工具。

在多台设备之间合并收藏列表：数据保存在你自己的 WebDAV 文件中，脚本通过页面内的 **♡ Sync** 面板完成配置与同步。

## 安装

1. 安装 [Tampermonkey](https://www.tampermonkey.net/) 或 [Violentmonkey](https://violentmonkey.github.io/)
2. 安装本仓库中的 [`openmusic-webdav-sync.user.js`](./openmusic-webdav-sync.user.js)
3. 打开 [qqovo.top](https://qqovo.top/)，点击右下角 **♡ Sync**
4. 填写 WebDAV **文件**地址（HTTPS，以 `.json` 结尾）、用户名与应用专用密码

配置成功后，建议将脚本头部的 `@connect *` 改为你的 WebDAV 域名，例如：

```text
// @connect cloud.example.com
```

## 使用说明

| 操作 | 行为 |
|------|------|
| **同步** | 合并本地与远端收藏（推荐日常使用） |
| **上传** | 用当前本地收藏覆盖远端文件 |
| **下载** | 用远端文件覆盖当前本地收藏 |
| **自动同步** | 在收藏 / 取消收藏后自动执行同步 |

首次在新设备上使用时，先 **同步** 即可拉齐两端差异。只有在你明确要整侧替换时，才使用上传或下载。

## 同步策略

- 远端状态包含 `entries`（当前收藏）与 `tombstones`（删除记录），按时间戳合并
- 写入 WebDAV 时使用 `If-Match` / `If-None-Match`，降低多设备并发覆盖风险
- 读取网站收藏列表时会重复确认；列表异常缩减时不会推断为大规模删除
- 自动同步仅提交你明确操作过的取消收藏；站点导入分块重试，未完成的变更保留在 WebDAV 供下次继续

## 安全建议

- 使用专用 WebDAV 账号与**应用密码**，不要使用主账号密码
- 远端文件仅用于存放收藏 JSON，不要写入其他敏感信息
- 仅支持 HTTPS WebDAV 地址

## 许可

[MIT](./LICENSE)
