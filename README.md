# 门店样架的固件回切与现场示范接续

只用虚拟光谱数组。paired 为对照示范，single 为单屏。控制盒 ack 和 adopted 独立。photometer 分灯道观测，screenShown 是前台那块屏实际显示。观众进入由 enterSeen 反馈。 独立 C 可以单屏验证。配对的两屏需逐一核验采用状态与灯道。

资料目录 inputs 包含 case.json。资料入口只检查文件和 JSON 外层格式。

## 本地运行

使用 Node.js 22 和 npm 安装锁定环境、检查资料并运行测试。

```sh
npm ci --ignore-scripts --no-audit --no-fund
node inspect-inputs.mjs
npm test
```

可向检查入口传入另一个资料目录。输出包含相对文件名及字节数，错误会附上文件名。
