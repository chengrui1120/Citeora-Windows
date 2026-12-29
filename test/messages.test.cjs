'use strict'

const test = require('node:test')
const assert = require('node:assert/strict')
const { userMessage, reportText, displayResult } = require('../src/ui/messages.js')
const { errorText } = require('../src/ui/common.js')

test('the shared error presenter strips nested Electron prefixes and leaves unknown messages intact', () => {
  assert.equal(errorText, reportText)
  assert.equal(userMessage(new Error("Error invoking remote method 'citeora:save': TypeError: 自定义提示")), '自定义提示')
  assert.equal(userMessage("Error: Error invoking remote method 'citeora:pick': CompatError: 原因不明"), '原因不明')
  assert.equal(userMessage('unknown reason'), 'unknown reason')
  assert.equal(userMessage('constructor'), 'constructor')
  assert.equal(userMessage(''), '')
})

test('Windows file errors explain the corrective action without printing a local path', () => {
  for (const [code, expected] of Object.entries({
    ENOENT: /找不到文件/, EACCES: /权限/, EPERM: /权限/, EBUSY: /正在使用/,
    ENOSPC: /空间不足/, EEXIST: /同名/, EROFS: /只能读取/, ENAMETOOLONG: /过长/
  })) {
    const path = 'C:\\Users\\Private\\test · 资料.pdf'
    const msg = userMessage(new Error(code + ": system error, open '" + path + "'"))
    assert.match(msg, expected)
    assert.ok(!msg.includes('Private') && !msg.includes(code))
    assert.equal(msg, userMessage(Object.assign(new Error('operation failed'), { code })))
  }
})

test('SQLite and Chromium errors get actionable explanations', () => {
  assert.match(userMessage('database is locked'), /本机文库正在使用/)
  assert.match(userMessage('SQLITE_READONLY: attempt to write a readonly database'), /写入权限/)
  assert.match(userMessage('database disk image is malformed'), /保留现有文库文件/)
  assert.match(userMessage('页面打开失败 · ERR_NAME_NOT_RESOLVED'), /^页面打开失败 · 找不到服务器/)
  assert.match(userMessage('ERR_CERT_DATE_INVALID'), /证书/)
  const message = userMessage('net::ERR_CONNECTION_REFUSED (-102) loading https://example.invalid/?key=hidden')
  assert.match(message, /拒绝连接/)
  assert.ok(!message.includes('hidden'))
})

test('HTTP diagnostics retain the service and status without changing domain-specific warnings', () => {
  assert.match(userMessage('服务器返回 HTTP 404'), /核对链接.*HTTP 404/)
  assert.match(userMessage('WebDAV 兼容传输失败（HTTP 503）'), /WebDAV.*稍后重试.*HTTP 503/)
  assert.match(userMessage('华为云盘读取失败（HTTP 403）'), /华为云盘.*访问权限.*HTTP 403/)
  assert.match(userMessage('服务请求失败（HTTP 529）'), /服务请求失败.*HTTP 529/)
  assert.match(userMessage('华为授权未成功，请核对 Client ID、回调地址及 PKCE 配置（HTTP 400）'),
    /华为账号授权失败.*Client ID.*回调地址.*HTTP 400/)
  assert.match(userMessage('华为云盘重定向已阻止，未转发授权信息'), /未转发授权信息/)
  assert.match(userMessage('请填写华为开发者后台的 OAuth Client ID，不能使用应用包名'), /客户端编号.*不能使用应用包名/)
})

test('reading sync directs users to the current local import action and protects original files', () => {
  for (const raw of [
    '服务器没有提供强 ETag，或文库仍是旧分片。无法安全回写，请使用只读拉取。',
    '原文库缺少强 ETag，无法安全写入。旧版分片文库仅支持读取',
    '该目录不是可更新的原版云同步索引，请保留现有文件，改用只读拉取。'
  ]) {
    const text = userMessage(raw)
    assert.match(text, /导入鸿蒙文库.*仅导入到本机/)
    assert.doesNotMatch(text, /ETag|拉取/)
  }
  assert.match(userMessage('没有可安全匹配的 PDF。请先拉取鸿蒙版文库并核对附件版本。'), /导入鸿蒙文库.*PDF 版本/)
  assert.match(userMessage('未找到原版云文库，请选择包含 .citeora-sync 的上级目录'), /未找到鸿蒙文库.*包含 \.citeora-sync 子文件夹/)
  assert.match(userMessage('无法确认 WebDAV 执行 If-Match 条件，未替换云端文库（HTTP 409）'), /未替换云端文库.*HTTP 409/)
  assert.match(userMessage('WebDAV 未拒绝错误的 If-Match 条件，已停止写入以保护云端文库'), /版本不匹配.*已停止上传/)
})

test('indeterminate writes and conflicts keep the recovery path and exact state', () => {
  const path = '。原版备份位于 .citeora-sync/windows-backups/' + 'a'.repeat(64) + '.citeora'
  for (const raw of [
    '无法确认云端文库写入结果，请重新读取并核对，未自动重试（HTTP 503）' + path,
    '写入后无法读回云端文库，请重新读取并核对，未自动回滚（HTTP 503）' + path,
    '云端文库版本冲突，未覆盖其他设备的修改，请重新同步（HTTP 412）' + path,
    '远端已更新，本机文献在预览后发生了变化，未覆盖本机内容。请重新检查。'
  ]) assert.equal(userMessage(Object.assign(new Error(raw), { code: 'EBUSY' })), raw)
})

test('partial imports and mirrors preserve the title, counts and completion status', () => {
  const title = 'ETag · HTTP 404 · ENOENT'
  const prefix = title + ' 的 PDF 未导入 · '
  assert.equal(userMessage(prefix + "ENOENT: no such file or directory, open 'D:\\private · file'"), prefix + userMessage('ENOENT'))
  assert.match(userMessage('已保留文献信息，未能下载 PDF · 服务器返回 HTTP 403'), /^已保留文献信息，未能下载 PDF · .*权限/)
  const summary = '上次未完成 · 已镜像 3 篇文献，写入 4 份元数据、2 个 PDF，1 份副本未变化。有 1 篇未完成，' + title + ' · '
  assert.equal(userMessage(summary + 'ENOSPC'), summary + userMessage('ENOSPC'))
  assert.match(userMessage('sample.zip · ADM-ZIP: Invalid or unsupported zip format.'), /^sample.zip · 压缩包无法读取/)
  assert.match(userMessage('Citeora 云文库缺少唯一的 library.jsonl 或 library.json'), /文件缺失或重复/)
  assert.match(userMessage('Invalid PDF structure.'), /PDF 文件不完整/)
})

test('phrases inside names, reports and successful actions are never globally substituted', () => {
  for (const text of [
    'HTTP 404 和 ETag 的研究', '已加入“ENOENT”', '同步完成 · 上传 3 项，接收 2 项',
    '主 PDF 与备份清单不符 · HTTP 404', 'PDF 已更改，无法验证，未覆盖备份 · ENOENT',
    'test.citeora · PDF 文件无效 · database is locked', '上传 · ERR_NAME_NOT_RESOLVED',
    '未覆盖原文件 · 系统报告了 ENOSPC 错误'
  ]) assert.equal(userMessage(text), text)
})

test('only known status fields and reports are adapted for display', () => {
  const last='已读取鸿蒙外部目录 5 篇，新增 3 篇，复制 2 个 PDF'
  const lastMessage='已镜像 2 篇文献，写入 3 份元数据、1 个 PDF，2 份副本未变化'
  assert.match(displayResult('harmonyPull',last),/^已从鸿蒙文库读取 5 篇文献，新增 3 篇，复制 2 个 PDF/)
  assert.equal(displayResult('harmonyStatus',{last,root:'原版云文库'}).root,'原版云文库')
  assert.match(displayResult('harmonyStatus',{last}).last,/鸿蒙文库读取/)
  assert.match(displayResult('mirrorStatus',{lastMessage}).lastMessage,/副本已更新.*2 篇文献.*3 份文献信息.*1 个 PDF.*2 份副本/)
  assert.match(errorText('上次未完成 · '+lastMessage+'。有 1 篇未完成，原版云文库 · EPERM'),/部分副本未能更新.*有 1 篇未完成，原版云文库 · 没有访问权限/)
  assert.match(displayResult('cloudStatus',{lastMessage:'上次未完成 · ENOSPC'}).lastMessage,/存储空间不足/)
  assert.equal(displayResult('aiAsk',lastMessage),lastMessage)
  assert.equal(displayResult('translate',last),last)
  const record={title:last,notes:lastMessage}
  assert.equal(displayResult('state',record),record)
  assert.equal(displayResult('huaweiPull',undefined),undefined)
})

test('reading results keep counts, cloud changes and the next step explicit',()=>{
  const report='已核对 3 篇 PDF，上传 2 篇阅读记录，接收 1 篇。写入前的索引已备份在 .citeora-sync/windows-backups/。请在鸿蒙版执行同步。'
  const shown=displayResult('compatReadersCommit',report)
  assert.match(shown,/上传 2 篇阅读记录，接收 1 篇.*已在云端备份.*鸿蒙版再同步一次/)
  assert.doesNotMatch(shown,/索引|windows-backups/)
})
