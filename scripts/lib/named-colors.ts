// CSS の色の名前（red、white など）を、色を受ける項目の値の中から探す。scripts/lint-tokens.ts が使う。
//
// 止めるもの: `style={{ color: 'red' }}`、`background: 'white'`、CSS の `color: red`、`background: white`、
//             SVG の `fill="red"`。
// 通すもの:   transparent、currentColor、inherit・initial・unset・revert・none（値ではないもの。下の一覧に無い）。
//             `var(--color-red)` のような、トークンの名前の中の言葉。色を受けない所に書いた言葉。

/** CSS Color Module の、名前つきの色の全部（148個）。 */
export const NAMED_COLORS =
  'aliceblue|antiquewhite|aqua|aquamarine|azure|beige|bisque|black|blanchedalmond|blue|blueviolet|brown|burlywood|' +
  'cadetblue|chartreuse|chocolate|coral|cornflowerblue|cornsilk|crimson|cyan|darkblue|darkcyan|darkgoldenrod|darkgray|' +
  'darkgreen|darkgrey|darkkhaki|darkmagenta|darkolivegreen|darkorange|darkorchid|darkred|darksalmon|darkseagreen|' +
  'darkslateblue|darkslategray|darkslategrey|darkturquoise|darkviolet|deeppink|deepskyblue|dimgray|dimgrey|dodgerblue|' +
  'firebrick|floralwhite|forestgreen|fuchsia|gainsboro|ghostwhite|gold|goldenrod|gray|green|greenyellow|grey|honeydew|' +
  'hotpink|indianred|indigo|ivory|khaki|lavender|lavenderblush|lawngreen|lemonchiffon|lightblue|lightcoral|lightcyan|' +
  'lightgoldenrodyellow|lightgray|lightgreen|lightgrey|lightpink|lightsalmon|lightseagreen|lightskyblue|lightslategray|' +
  'lightslategrey|lightsteelblue|lightyellow|lime|limegreen|linen|magenta|maroon|mediumaquamarine|mediumblue|' +
  'mediumorchid|mediumpurple|mediumseagreen|mediumslateblue|mediumspringgreen|mediumturquoise|mediumvioletred|' +
  'midnightblue|mintcream|mistyrose|moccasin|navajowhite|navy|oldlace|olive|olivedrab|orange|orangered|orchid|' +
  'palegoldenrod|palegreen|paleturquoise|palevioletred|papayawhip|peachpuff|peru|pink|plum|powderblue|purple|' +
  'rebeccapurple|red|rosybrown|royalblue|saddlebrown|salmon|sandybrown|seagreen|seashell|sienna|silver|skyblue|' +
  'slateblue|slategray|slategrey|snow|springgreen|steelblue|tan|teal|thistle|tomato|turquoise|violet|wheat|white|' +
  'whitesmoke|yellow|yellowgreen'

const NAMED_COLOR = new RegExp(`(?<![\\w-])(?:${NAMED_COLORS})(?![\\w-])`, 'gi')

// 色を受ける項目。CSS の書き方（kebab）、style の書き方（camel）、SVG の属性。
const CSS_PROPS =
  '(?:(?:background|border|outline|text-decoration|column-rule|text-emphasis)(?:-[a-z-]+)?|' +
  '(?:caret|accent|flood|lighting|stop|scrollbar)-color|color|fill|stroke|box-shadow|text-shadow|filter|--[\\w-]+)'
const JS_PROPS =
  '(?:color|background(?:Color|Image)?|' +
  'border(?:Top|Right|Bottom|Left|Block|Inline|BlockStart|BlockEnd|InlineStart|InlineEnd)?(?:Color)?|outline(?:Color)?|' +
  'textDecoration(?:Color)?|columnRule(?:Color)?|caretColor|accentColor|floodColor|lightingColor|stopColor|' +
  'fill|stroke|boxShadow|textShadow|filter)'

/** CSS の宣言 `項目: 値` の、値の部分。 */
const CSS_DECL = new RegExp(`(?<![\\w-])${CSS_PROPS}\\s*:\\s*([^;{}]+)`, 'gi')
/** style のオブジェクトや JSX の属性: `項目: '値'`、`項目="値"`、`項目={'値'}`。 */
const JS_VALUE = new RegExp(`(?<![\\w-.])${JS_PROPS}\\s*[:=]\\s*\\{?\\s*(['"\`])([^'"\`]*)\\1`, 'g')

export interface NamedColorHit {
  /** 行の中の桁（0 から）。 */
  index: number
  text: string
}

/** 1行の中の、色を受ける項目に書かれた色の名前。 */
export function namedColors(line: string, isCss: boolean): NamedColorHit[] {
  const out: NamedColorHit[] = []
  const scan = (value: string, offset: number) => {
    // トークンを引いている所（var(--…)）は、名前に色の言葉が入っていてもよい。
    const cleaned = value.replace(/var\([^)]*\)/g, (whole) => ' '.repeat(whole.length))
    NAMED_COLOR.lastIndex = 0
    for (let m = NAMED_COLOR.exec(cleaned); m; m = NAMED_COLOR.exec(cleaned)) {
      out.push({ index: offset + m.index, text: m[0] })
    }
  }
  if (isCss) {
    // @apply の行は、クラスの名前の並び（色の名前の決まりは、クラスの側で見る）。
    if (line.includes('@apply')) return out
    CSS_DECL.lastIndex = 0
    for (let m = CSS_DECL.exec(line); m; m = CSS_DECL.exec(line)) scan(m[1], m.index + m[0].length - m[1].length)
  } else {
    JS_VALUE.lastIndex = 0
    for (let m = JS_VALUE.exec(line); m; m = JS_VALUE.exec(line)) scan(m[2], m.index + m[0].length - m[2].length - 1)
  }
  return out
}
