# 足迹（网页版）

按北京时间的日期查看 iPhone（Overland）上报的轨迹：24 小时时间条、回放、停留与移动识别。

- `npm start`：在 http://localhost:8000 打开；`npm test`：测试轨迹逻辑
- 纯静态文件，没有构建步骤。底图来自 OpenFreeMap（WGS-84，不需要转换坐标），地图库在 `vendor/`
- 数据经 `supabase/functions/footprints-api` 读取，页面里没有任何 key；用「我的书房」的账号登录，RLS 只允许主人读取
- 登录后先看到「家人」：每台设备（按 Overland 的 Device ID）的最新位置、更新时间和电量，点一个进入它的轨迹。隐藏设备只影响当前浏览器
- 数据库视图 `location_latest` 的 SQL 在 `footprints-backend`
- 看今天时每 30 秒检查一次，只拉新存入的点；页面在后台时暂停
- `demo.js` 是虚构的一天
