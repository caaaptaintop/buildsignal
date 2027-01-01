export const brandChinese = '筑'
export const brandEnglish = 'BuildSignal'
export const brandName = `${brandChinese} · ${brandEnglish}`
export const ogCard = {
  path: 'assets/og-card.png', width: 1200, height: 630, bytes: 102612,
  sha256: '22f465c1c5a88501b9b1bafcdebafcaf6915396a2ac2705b0ee49a9406d9f4df',
} as const
export const logoPath = 'assets/logo.svg'
export const faviconPath = 'favicon.svg'

function symbol(style = '') {
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 32">
${style}<g id="layer-architecture" fill="none" stroke="#27323D" stroke-width="1.65" stroke-linecap="round" stroke-linejoin="round">
  <path d="M4.4 16.9h1.7L16 10.75l9.9 6.15h1.7M9 18v9.6M23 18v9.6M6.4 27.6h19.2"/>
</g>
<g id="layer-signal" fill="#B43B2A" stroke="#B43B2A" stroke-width="1.35" stroke-linecap="round">
  <circle cx="16" cy="7.9" r="1.1" stroke="none"/>
  <path d="M10.8 5.75Q16 2.6 21.2 5.75" fill="none"/>
</g>
</svg>\n`
}

export const brandAssets: ReadonlyMap<string, string> = new Map([
  [logoPath, symbol()],
  [faviconPath, symbol(`<style>
  @media (prefers-color-scheme: dark) {
    #layer-architecture { stroke: #FAF9F6 }
    #layer-signal { fill: #E05A47; stroke: #E05A47 }
  }
</style>\n`)],
])
