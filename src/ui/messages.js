// Match complete diagnostics only. Titles, paths in recovery instructions and
// the result of a partial operation must survive presentation unchanged.
function catalogue(groups) {
  const result = new Map()
  for (const [aliases, text] of groups) {
    for (const key of aliases) result.set(key, text)
  }
  return result
}

const messages = catalogue([
  [['ENOENT', 'ERR_FILE_NOT_FOUND'], '找不到文件或文件夹，请确认它仍在原处，并已下载到本机'],
  [['EACCES', 'EPERM', 'ERR_ACCESS_DENIED'], '没有访问权限，请检查文件或文件夹的权限'],
  [['ENOSPC', 'EDQUOT', 'SQLITE_FULL'], '存储空间不足，请腾出空间后重试'],
  [['EBUSY', 'ETXTBSY'], '文件正在使用，请关闭占用它的程序后重试'],
  [['EEXIST'], '已有同名文件或文件夹，请选择其他名称或位置'],
  [['ENOTDIR'], '所选位置不是文件夹，请重新选择'],
  [['EISDIR'], '所选位置是文件夹，请选择文件'],
  [['EROFS'], '此位置只能读取，请选择可写入的文件夹'],
  [['ENAMETOOLONG'], '文件名或路径过长，请缩短名称或选择层级较少的文件夹'],
  [['EMFILE', 'ENFILE'], '同时打开的文件过多，请关闭部分文件后重试'],
  [['EIO', 'SQLITE_IOERR'], '无法读写文件，请检查磁盘和文件所在位置'],
  [['SQLITE_BUSY', 'SQLITE_LOCKED'], '本机文库正在使用，请稍后重试'],
  [['SQLITE_READONLY'], '本机文库只能读取，请检查文库文件夹的写入权限'],
  [['SQLITE_CANTOPEN'], '无法打开本机文库，请检查文库文件夹是否可用以及访问权限'],
  [['SQLITE_CORRUPT', 'SQLITE_NOTADB'], '本机文库可能已损坏，请保留现有文库文件并检查备份'],
  [['ENOTFOUND', 'EAI_AGAIN', 'ERR_NAME_NOT_RESOLVED', 'ERR_NAME_RESOLUTION_FAILED'], '找不到服务器，请检查网址和网络连接'],
  [['ETIMEDOUT', 'ERR_TIMED_OUT', 'ERR_CONNECTION_TIMED_OUT', 'UND_ERR_CONNECT_TIMEOUT'], '连接超时，请检查网络后重试'],
  [['ERR_INTERNET_DISCONNECTED', 'ENETUNREACH', 'EHOSTUNREACH'], '无法连接网络，请检查网络连接'],
  [['ECONNREFUSED', 'ERR_CONNECTION_REFUSED'], '服务器拒绝连接，请检查服务地址和服务是否已启动'],
  [['ECONNRESET', 'ERR_CONNECTION_RESET', 'ERR_CONNECTION_CLOSED', 'ERR_NETWORK_CHANGED', 'ERR_CONNECTION_ABORTED'], '网络连接已中断，请检查网络后重试'],
  [['ERR_CERT_INVALID', 'CERT_HAS_EXPIRED', 'UNABLE_TO_VERIFY_LEAF_SIGNATURE', 'DEPTH_ZERO_SELF_SIGNED_CERT', 'SELF_SIGNED_CERT_IN_CHAIN', 'ERR_TLS_CERT_ALTNAME_INVALID'], '无法验证服务器证书，请检查网址、系统时间和证书设置'],
  [['ERR_SSL_PROTOCOL_ERROR', 'EPROTO'], '无法建立安全连接，请检查服务地址和证书设置'],
  [['ERR_INVALID_URL'], '网址无效，请输入完整的网址'],
  [['ERR_TOO_MANY_REDIRECTS'], '网页多次跳转，无法打开，请检查网址'],
  [['ERR_PROXY_CONNECTION_FAILED', 'ERR_TUNNEL_CONNECTION_FAILED'], '无法通过代理连接，请检查代理设置']
])

const prompts = catalogue([
  [['云端文献索引无效，未覆盖本地文库'], '云端文库信息不完整，本机文库没有被覆盖'],
  [['无法读取云端文献索引'], '无法读取云端文库信息，请检查文件是否已同步完成'],
  [['云端索引缺失或校验失败，请等待网盘下载完成后重试'], '云端文库文件缺失或不完整，请等云盘下载完成后重试'],
  [['云端未确认文库索引，本地更改会在下次同步重试'], '无法确认云端是否已保存本机更改，下次同步时会重试'],
  [['文库索引超过 64 MiB，请先精简订阅缓存'], '文库信息过大，请减少保留的订阅文章后重试'],
  [['读取原版云文库失败，请检查服务和授权'], '无法读取鸿蒙文库，请检查连接和访问权限'],
  [['原版云文库文件为空、格式无法识别或超过大小限制'], '鸿蒙文库为空、格式无法识别或文件过大'],
  [['原版文库的分类层级过深或存在循环引用'], '鸿蒙文库的分类层级过多或上下级关系有误，请检查分类'],
  [['原版文库中存在不能区分的同名记录，已保留本机文库'], '无法区分鸿蒙文库中的同名文献，已保留本机文库'],
  [['无法合并原版文献，已保留本机记录'], '无法合并鸿蒙文献，已保留本机记录'],
  [['原版云文库格式异常，已停止写入'], '无法识别鸿蒙文库格式，已停止上传'],
  [['原版文库存在重复字段，已停止写入'], '鸿蒙文库中有重复信息，已停止上传'],
  [['无法定位原版文库字段'], '无法找到需要更新的文库信息，已停止上传'],
  [['原版 PDF 版本记录无效或重复'], '无法确认鸿蒙版使用的是哪一份 PDF'],
  [['原版 PDF 阅读位置无效'], '无法识别鸿蒙版的阅读位置'],
  [['原版文库缺少主 PDF 阅读记录'], '鸿蒙文库中找不到这份 PDF 的阅读记录'],
  [['旧分片、完整备份或加密文库仅支持读取'], '当前文库只支持导入，无法将修改同步到云端'],
  [['一端曾清空批注，缺少共同快照，无法确认另一端的批注是否应保留'], '一台设备清空过批注，无法确认另一台设备上的批注是否应保留'],
  [['两端调整了批注顺序，无法确定绘制层级'], '两端都调整过批注顺序，无法确定哪个顺序正确'],
  [['共同快照的批注记录格式无效'], '无法读取上次同步的批注'],
  [['共同快照的批注编号缺失或重复'], '无法区分上次同步的批注'],
  [['Windows 本地加密不可用，未保存凭据'], 'Windows 暂时无法加密保存登录信息，请稍后重试'],
  [['无法使用本机已保存的凭据，请在设置中重新输入'], '无法使用已保存的登录信息，请在设置中重新填写'],
  [['database is locked', 'database table is locked'], messages.get('SQLITE_BUSY')],
  [['database or disk is full'], messages.get('SQLITE_FULL')],
  [['attempt to write a readonly database'], messages.get('SQLITE_READONLY')],
  [['unable to open database file'], messages.get('SQLITE_CANTOPEN')],
  [['database disk image is malformed', 'file is not a database'], messages.get('SQLITE_CORRUPT')],
  [['disk I/O error'], messages.get('SQLITE_IOERR')],
  [['Invalid URL'], messages.get('ERR_INVALID_URL')],
  [['Failed to fetch', 'fetch failed', 'Network request failed'], '无法连接服务器，请检查网络和服务地址'],
  [['The operation was aborted due to timeout', 'The operation timed out.'], '请求超时，请稍后重试'],
  [['Invalid PDF structure.', 'Invalid PDF structure', 'PDF file is empty, i.e. its size is zero bytes.'], 'PDF 文件不完整或格式异常，请核对原文件'],
  [['No password given', 'No password given.'], '此 PDF 需要密码才能打开'],
  [['Incorrect Password', 'Incorrect Password.'], 'PDF 密码不正确，请核对后重试'],
  [['服务器没有提供强 ETag，或文库仍是旧分片。无法安全回写，请使用只读拉取。', '原文库缺少强 ETag，无法安全写入。旧版分片文库仅支持读取'], '无法核对云端文库版本，或旧版文库仍分成多个文件。为避免覆盖其他设备的修改，请选择“导入鸿蒙文库”，仅导入到本机'],
  [['原文库备份内容或强 ETag 校验失败，未替换云端文库'], '无法确认备份内容或版本是否正确，未替换云端文库'],
  [['无法确认 WebDAV 执行 If-Match 条件，未替换云端文库'], '无法确认 WebDAV 会阻止覆盖较新的版本，未替换云端文库'],
  [['WebDAV 未拒绝错误的 If-Match 条件，已停止写入以保护云端文库'], 'WebDAV 未能阻止版本不匹配的写入。为保护云端文库，已停止上传'],
  [['需要支持条件写入的 WebDAV 文库'], '请选择能在版本变化时阻止覆盖的 WebDAV 服务'],
  [['此文件不是可双向同步的鸿蒙文库索引，请先在鸿蒙版同步文库', '发现旧版文库或未完成的分片，请先在鸿蒙版核对云端内容'], '此文库暂时无法双向同步。请先在鸿蒙版完成一次同步，再重试'],
  [['云端文库缺少强 ETag 或仍为旧版分片，无法安全同步', 'WebDAV 未返回有效的文件内容和强 ETag，无法安全同步'], '无法确认云端文库的版本。请先在鸿蒙版完成同步，并确认 WebDAV 支持条件写入'],
  [['WebDAV 未执行 If-Match 条件，已停止写入以保护云端资料', 'WebDAV 未执行 If-None-Match 条件，已停止写入以保护云端资料'], 'WebDAV 无法阻止覆盖其他设备的修改，已停止上传。请使用支持条件写入的服务'],
  [['旧版 WebDAV 分片仅支持读取。请先使用鸿蒙版完成合并，再同步到此位置。'], '旧版文库分成了多个文件，目前只能读取。请先在鸿蒙版合并文库，再同步到此位置'],
  [['该目录不是可更新的原版云同步索引，请保留现有文件，改用只读拉取。'], '无法安全更新此文件夹中的文库。请保留现有文件，选择“导入鸿蒙文库”，仅导入到本机'],
  [['原版 PDF 的批注或时间戳无效，已停止写入'], '原 PDF 的批注或修改时间无效，已停止写入'],
  [['PDF 时间戳超过上限，已停止写入'], 'PDF 的修改时间超出允许范围，已停止写入'],
  [['PDF 批注不可序列化'], '无法保存此 PDF 的批注，已停止写入'],
  [['批注或页码回读校验不一致，已停止写入。'], '复查时发现批注或页码与预期不符，已停止写入'],
  [['请填写华为开发者后台的 OAuth Client ID，不能使用应用包名'], '请填写华为开发者后台提供的客户端编号（Client ID），不能使用应用包名'],
  [['华为授权未成功，请核对 Client ID、回调地址及 PKCE 配置'], '华为账号授权失败，请核对客户端编号（Client ID）、回调地址和应用的授权设置'],
  [['华为授权回调地址不匹配'], '华为登录返回的地址与登记的回调地址不一致，请核对设置'],
  [['无法监听本机回调端口，请核对已登记端口是否可用'], '暂时无法在本机接收华为登录结果，请检查登记的端口是否被占用'],
  [['无法使用本机已保存的凭据，请在设置中重新输入'], '无法读取本机保存的登录信息或密钥，请在设置中重新输入'],
  [['Citeora 云文库缺少唯一的 library.jsonl 或 library.json'], '备份包中的文库信息文件缺失或重复，请检查备份是否完整'],
  [['Citeora 云文库成员数量超过上限'], '文库压缩包内的文件数量过多'],
  [['Citeora 云文库元数据过大'], '文献信息过大，请分批处理'],
  [['文献元数据总量超过 128 MiB，请分目录读取'], '文献信息总量超过 128 MiB，请分文件夹读取'],
  [['本机 PDF 内容与索引不符'], '本机 PDF 与文库记录的版本不一致'],
  [['不允许读写此 WebDAV 文库路径'], '为保护云端文件，已阻止访问此文库位置'],
  [['WebDAV 必须使用 HTTPS，仅本机回环地址允许 HTTP'], 'WebDAV 请使用 HTTPS 地址。只有连接本机服务时才能使用 HTTP'],
  [['WebDAV 重定向已阻止，请填写最终服务地址', '已阻止 WebDAV 重定向，请填写最终服务地址'], 'WebDAV 要求跳转到其他地址，已阻止跳转。请直接填写最终服务地址'],
  [['华为云盘重定向已阻止，未转发授权信息'], '华为云盘要求跳转到其他地址，已阻止跳转，未转发授权信息'],
  [['服务重定向已阻止，请使用最终服务地址'], '已阻止服务跳转到其他地址，请直接填写最终服务地址'],
  [['备份元数据过大'], '备份中的文献信息过大'],
  [['归档路径无效'], '压缩包内的文件路径无效'],
  [['请选择包含唯一 Citeora 文献库的 .citeora 或 ZIP 文件'], '请选择只包含一个 Citeora 文库的 .citeora 或 ZIP 文件'],
  [['同步子目录无效，请检查目录名称或符号链接'], '无法使用同步文件夹，请核对名称并选择实际文件夹，避免使用文件夹链接'],
  [['WebDAV 根路径不正确'], 'WebDAV 服务地址中的文件夹路径无效，请检查地址'],
  [['WebDAV 版本冲突（HTTP 412），云端内容已变化，请重新同步'], '云端文库已变化，请重新同步（HTTP 412）'],
  [['未找到原版云文库，请选择包含 .citeora-sync 的上级目录'], '未找到鸿蒙文库。请选择包含 .citeora-sync 子文件夹的文库文件夹'],
  [['没有可安全匹配的 PDF。请先拉取鸿蒙版文库并核对附件版本。'], '没有找到可以安全同步的 PDF。请先选择“导入鸿蒙文库”，再核对两端的 PDF 版本是否一致']
])

const httpReasons = catalogue([
  [['400'], '请求内容无效，请检查输入和服务设置'],
  [['401'], '请检查登录信息或密钥是否有效'],
  [['403'], '服务器拒绝访问，请检查访问权限'],
  [['404', '410'], '找不到请求的内容，请核对链接或服务地址'],
  [['408', '504'], '服务器响应超时，请稍后重试'],
  [['409', '412'], '云端内容可能已变化，请先重新读取并核对'],
  [['413', '414'], '请求内容过长或文件过大，请缩小后重试'],
  [['423'], '文件已被锁定，请稍后重试'],
  [['429'], '请求过于频繁，请稍后重试'],
  [['500', '502', '503'], '服务器暂时无法处理请求，请稍后重试'],
  [['507'], '服务器存储空间不足，请清理后重试']
])

const services = new Map([
  ['服务器返回', '服务器未能完成请求'],
  ['WebDAV 操作失败', 'WebDAV 操作失败'],
  ['WebDAV 兼容传输失败', 'WebDAV 文库传输失败'],
  ['服务请求失败', '服务请求失败'],
  ['华为云盘读取失败', '华为云盘读取失败']
])

function stripPrefix(text) {
  // Electron can wrap an error that already contains a JS error name.
  return text.replace(/^(?:Error invoking remote method '[^'\r\n]+':\s*|(?:[A-Za-z]+)?Error(?: \[[A-Z0-9_]+\])?:\s*)+/, '')
}

function fromCode(code) {
  if (/^ERR_CERT_[A-Z_]+$/.test(code)) return messages.get('ERR_CERT_INVALID')
  return messages.get(code)
}

function diagnostic(text) {
  const exact = prompts.get(text) || fromCode(text)
  if (exact) return exact
  const http = /^(服务器返回|WebDAV 操作失败|WebDAV 兼容传输失败|服务请求失败|华为云盘读取失败)?(?: HTTP |（HTTP |HTTP )(\d{3})）?$/.exec(text)
  if (http) {
    const title = services.get(http[1])
    const reason = httpReasons.get(http[2])
    const description = !title || http[1] === '服务器返回' ? reason || services.get('服务器返回')
      : reason ? title + '，' + reason : title
    return description + '（HTTP ' + http[2] + '）'
  }
  // Keep HTTP details and recovery paths attached to their original warning.
  const suffix = /（HTTP \d{3}）(?:。原版备份位于 [^\r\n]+)?$/.exec(text)
  if (suffix) {
    const prompt = prompts.get(text.slice(0, suffix.index))
    if (prompt) return prompt + suffix[0]
  }
  const native = /^(?:net::|getaddrinfo |connect |read |write )?([A-Z][A-Z0-9_]+)(?=$|: | \(-?\d+\)| \S+\.\S+)/.exec(text)
  if (native) return fromCode(native[1])
  if (/^(?:ADM-ZIP: |Invalid or unsupported zip format\.|Invalid CEN header|Invalid LOC header|invalid (?:stored block lengths|distance too far back|block type)$)/.test(text)) {
    return '压缩包无法读取，请检查文件是否完整或重新下载'
  }
}

// In archive reports the last field is the title or filename, not an error.
// Other reports append an error after a title, progress summary or filename.
const endsInName = /(?:^| · )(?:上传|接收|双向|无法解析备份内容|备份包缺少文件|归档文件大小无效|备份数据损坏|主 PDF 与备份清单不符|PDF (?:附件校验失败|不可用|文件无效|已更改)|找不到主 PDF)[^·]* · /

export function userMessage(raw) {
  const text = stripPrefix(String(raw?.message ?? raw ?? ''))
  if (endsInName.test(text)) return text
  const split = text.lastIndexOf(' · ')
  if (split >= 0) {
    // A path in a Node filesystem diagnostic can itself contain the separator.
    const file = /(?:^| · )([A-Z]+): [^,\r\n]+, [a-z]+ '/.exec(text)
    if (file && fromCode(file[1])) return text.slice(0, file.index + (file.index ? 3 : 0)) + fromCode(file[1])
    const tail = stripPrefix(text.slice(split + 3))
    const detail = diagnostic(tail)
    if (detail) return text.slice(0, split + 3) + detail
    return text
  }
  const direct = diagnostic(text)
  if (direct) return direct
  if (typeof raw?.code === 'string' && !/[\u3400-\u9fff]/.test(text)) {
    return fromCode(raw.code) || text
  }
  return text
}

// Restrict conversions to known operation reports. Never process document
// content, an answer, a server address, a filename or an arbitrary return value.
export function reportText(value) {
  const text = userMessage(value)
  if (text.startsWith('上次未完成 · ')) return '上次未完成 · ' + reportText(text.slice('上次未完成 · '.length))
  if (/^已读取(?:原版云文库|鸿蒙外部目录) \d+ 篇，新增 /.test(text)) {
    return text.replace(/^已读取(?:原版云文库|鸿蒙外部目录) (\d+) 篇/,'已从鸿蒙文库读取 $1 篇文献')
      .replace(/，保护 (\d+) 篇本机记录/,'，保留 $1 篇本机文献')
      .replace('失败或校验未通过','失败或文件不完整')
      .replace(/，未应用原版回收站中的 (\d+) 条删除记录$/,'，本机保留了鸿蒙版已删除的 $1 篇文献')
  }
  if (/^已核对 \d+ 篇 PDF，上传 /.test(text)) {
    return text.replace('写入前的索引已备份在 .citeora-sync/windows-backups/。请在鸿蒙版执行同步。','已在云端备份更新前的文库信息。请在鸿蒙版再同步一次。')
      .replace('未改写云端索引。','云端文库保持不变。')
  }
  if (/^已镜像 \d+ 篇文献，/.test(text)) {
    return text.replace(/^已镜像 (\d+) 篇文献，写入 (\d+) 份元数据、(\d+) 个 PDF，(\d+) 份副本未变化/,
      (match,n,m,p,u)=> (text.includes('篇未完成，')?'部分副本未能更新':'副本已更新')+' · 共 '+n+' 篇文献，保存了 '+m+' 份文献信息和 '+p+' 个 PDF，'+u+' 份副本无需更新')
  }
  if (text==='连接成功，目标可读取。首次同步将检查写入能力。') return '连接成功，可以读取文库文件夹。首次同步时会检查能否上传。'
  if (text==='外部目录设置已保存') return '副本设置已保存'
  if (text==='已断开，保留本机与远端文库') return '已断开连接，本机和云端的文库均已保留'
  if (text==='正在制作外部镜像，请稍后再试') return '正在更新副本，请稍后再试'
  if (text==='镜像目录不可用，请检查同名文件或目录链接') return '无法保存副本，请选择其他文件夹'
  return text
}

const reports = new Set(['harmonyPull','huaweiPull','compatPull','compatReadersCommit','mirrorRun','mirrorSave','cloudProbe','cloudForget','cloudRun'])
export function displayResult(action, value) {
  if (typeof value==='string' && reports.has(action)) return reportText(value)
  if ((action==='cloudStatus' || action==='mirrorStatus') && value?.lastMessage)
    return {...value,lastMessage:reportText(value.lastMessage)}
  if (action==='harmonyStatus' && value?.last) return {...value,last:reportText(value.last)}
  return value
}
