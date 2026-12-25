# trace-web · 足迹（浏览器版）

在线地址：https://joseph19820124.github.io/trace-web/ 。macOS 版在单独的 repo `duet`。

按北京时间的日期查看 iPhone（Overland）上报的轨迹：24 小时时间条、回放、停留与移动识别。

- `npm start`：在 http://localhost:8000 打开；`npm test`：测试轨迹逻辑
- 纯静态文件，没有构建步骤。底图来自 OpenFreeMap（WGS-84，不需要转换坐标），地图库在 `vendor/`
- 数据经 `supabase/functions/footprints-api` 读取，页面里没有任何 key；用「我的书房」的账号登录，RLS 只允许主人读取
- `demo.js` 是虚构的一天
