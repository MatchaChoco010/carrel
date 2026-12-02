/**
 * 構造化出力の JSON で制御文字に化けた LaTeX のコマンドを戻す(#347)。
 *
 * モデルが JSON の文字列にバックスラッシュを 1 つだけ書くと、`\boldsymbol` の `\b` や
 * `\textbf` の `\t` がエスケープとして読まれ、制御文字になる。英小文字が続く位置の
 * 制御文字は、元はコマンドの先頭だったものとして戻す。
 *
 * 改行は戻さない。`\nu` が化けたものと、改行の後に `u` で始まる行とを見分けられない。
 */
export function repairLatexEscapes(text: string): string {
  return (
    text
      // 端末の文字飾りの制御列。数式の太字をこれで書いてくることがある。
      .replace(/\u001b\[[0-9;]*m/g, '')
      .replace(/\u0008(?=[a-z])/g, '\\b')
      .replace(/\u000c(?=[a-z])/g, '\\f')
      .replace(/\r(?=[a-z])/g, '\\r')
      // 行頭のタブは字下げなので残す。
      .replace(/(?<=[^\n])\t(?=[a-z])/g, '\\t')
      .replace(/\u0000(?=[A-Za-z])/g, '\\')
      .replace(/\u0000/g, '')
  )
}
