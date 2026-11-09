// 输入仅来自服务端已清洗的受限HTML；仅适配图片地址，避免全局解码正文中的文本实体。
function render(html, media) {
  return html.replace(/<img\b[^>]*>/g, tag => tag
    .replace(/\bsrc="(\/api\/v1\/media\/[^"\s]+)"/, (_all, src) => `src="${media(src.replace(/&amp;/g, '&'))}"`)
    .replace('<img', '<img style="display:block;max-width:100%;height:auto;margin:16px 0;"'))
}
module.exports = { render }
