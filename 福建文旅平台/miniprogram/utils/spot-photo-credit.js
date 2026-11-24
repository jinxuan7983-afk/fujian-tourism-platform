const creditBlock = /(?:^|\r?\n\r?\n)封面摄影《([^》\r\n]+)》｜作者 ([^｜\r\n]+)｜([^\r\n]+)\r?\n原图 (https:\/\/[^\s]+)\r?\n许可条款 (https:\/\/[^\s]+)\r?\n本地处理 ([^\r\n]+)\s*$/

function splitPhotoCredit(description = '') {
  const match = creditBlock.exec(description)
  if (!match) return { description, photoCredit: null }
  const [, title, author, license, sourceUrl, licenseUrl, changes] = match
  return {
    description: description.slice(0, match.index),
    photoCredit: { title, author, license, sourceUrl, licenseUrl, changes }
  }
}

module.exports = { splitPhotoCredit }
