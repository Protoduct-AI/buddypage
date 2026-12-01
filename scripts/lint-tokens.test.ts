import { describe, expect, test } from 'bun:test'
import { type Rule, lintSource, targetFiles } from './lint-tokens'

const rules = (file: string, text: string): Rule[] => lintSource(file, text).map((v) => v.rule)
const tsx = (cls: string) => `export const X = () => <div className="${cls}" />`

describe('lint:tokens — colours', () => {
  test('hex, rgb(), hsl() and oklch() literals are caught in TSX and CSS', () => {
    expect(rules('a.tsx', `const c = '#1C4B7C'`)).toEqual(['color'])
    expect(rules('a.tsx', `const c = '#fff'`)).toEqual(['color'])
    expect(rules('a.css', '.x { color: rgb(0 0 0 / 50%); }')).toEqual(['color'])
    expect(rules('a.css', '.x { background: hsl(210 50% 40%); }')).toEqual(['color'])
    expect(rules('a.css', '.x { color: oklch(0.7 0.1 200); }')).toEqual(['color'])
    expect(rules('a.tsx', `<div style={{ color: 'rgba(0,0,0,.5)' }} />`)).toEqual(['color'])
  })

  test('Tailwind palette classes and white/black are caught, with variants and opacity', () => {
    expect(rules('a.tsx', tsx('bg-red-500'))).toEqual(['color'])
    expect(rules('a.tsx', tsx('hover:text-blue-600/80'))).toEqual(['color'])
    expect(rules('a.tsx', tsx('text-white'))).toEqual(['color'])
    expect(rules('a.tsx', tsx('dark:bg-black/50'))).toEqual(['color'])
    expect(rules('a.tsx', tsx('border-[#ddd]'))).toEqual(['color', 'color'])
  })

  test('token references pass', () => {
    expect(rules('a.tsx', tsx('bg-background text-muted-foreground border-border ring-ring'))).toEqual([])
    expect(rules('a.tsx', tsx('bg-(--color-bg-sunken) text-(--color-text-sub) bg-primary/90'))).toEqual([])
    expect(rules('a.css', '.x { color: var(--color-link); background: hsl(var(--x)); }')).toEqual([])
    expect(rules('a.css', '.x { color: color-mix(in srgb, var(--color-text) 50%, transparent); }')).toEqual([])
  })

  test('a URL fragment or an id that is not a colour is not flagged', () => {
    expect(rules('a.tsx', `<a href="#section-two">x</a>`)).toEqual([])
    expect(rules('a.tsx', `document.querySelector('#root')`)).toEqual([])
  })
})

describe('lint:tokens — radius', () => {
  test('px values, arbitrary values and off-scale utilities are caught', () => {
    expect(rules('a.tsx', tsx('rounded-[4px]'))).toEqual(['radius'])
    expect(rules('a.tsx', tsx('rounded'))).toEqual(['radius'])
    expect(rules('a.tsx', tsx('rounded-t'))).toEqual(['radius'])
    expect(rules('a.tsx', tsx('rounded-xl'))).toEqual(['radius'])
    expect(rules('a.tsx', tsx('rounded-2xl'))).toEqual(['radius'])
    expect(rules('a.css', '.x { border-radius: 8px; }')).toEqual(['radius'])
    expect(rules('a.tsx', `<div style={{ borderRadius: 8 }} />`)).toEqual(['radius'])
  })

  test('role tokens, the token scale, full and none pass', () => {
    expect(
      rules('a.tsx', tsx('rounded-(--radius-card) rounded-t-(--radius-menu) rounded-[var(--radius-btn)]')),
    ).toEqual([])
    expect(rules('a.tsx', tsx('rounded-xs rounded-sm rounded-md rounded-lg rounded-full rounded-none'))).toEqual([])
    expect(rules('a.css', '.x { border-radius: var(--radius-card); }')).toEqual([])
    expect(rules('a.css', '.x { border-radius: 0; }')).toEqual([])
  })
})

describe('lint:tokens — type', () => {
  test('font families written out are caught', () => {
    expect(rules('a.css', `.x { font-family: "Inter", sans-serif; }`)).toEqual(['font-family'])
    expect(rules('a.tsx', `<p style={{ fontFamily: 'Inter' }} />`)).toEqual(['font-family'])
    expect(rules('a.tsx', tsx("font-['Inter']"))).toEqual(['font-family'])
  })

  test('stock and arbitrary font sizes are caught', () => {
    expect(rules('a.tsx', tsx('text-sm'))).toEqual(['font-size'])
    expect(rules('a.tsx', tsx('md:text-2xl'))).toEqual(['font-size'])
    expect(rules('a.tsx', tsx('text-[11px]'))).toEqual(['font-size'])
    expect(rules('a.tsx', tsx('text-[0.65rem]'))).toEqual(['font-size'])
    expect(rules('a.css', '.x { font-size: 14px; }')).toEqual(['font-size'])
    expect(rules('a.tsx', `<p style={{ fontSize: 14 }} />`)).toEqual(['font-size'])
  })

  test('roles and token references pass', () => {
    expect(
      rules('a.tsx', tsx('font-sans font-display font-mono font-medium text-ui text-small text-caption text-h2')),
    ).toEqual([])
    expect(rules('a.css', '.x { font-family: var(--font-body); font-size: var(--text-ui-size); }')).toEqual([])
    expect(rules('a.tsx', tsx('text-center text-left text-balance text-foreground'))).toEqual([])
  })
})

describe('lint:tokens — shadows', () => {
  test('stock, arbitrary and literal shadows are caught', () => {
    expect(rules('a.tsx', tsx('shadow'))).toEqual(['shadow'])
    expect(rules('a.tsx', tsx('shadow-md'))).toEqual(['shadow'])
    expect(rules('a.tsx', tsx('shadow-[0_1px_2px_#000]'))).toEqual(['color', 'shadow'])
    // 影の値の直書きと、その中の色の名前（black）の、両方が出る。
    expect(rules('a.css', '.x { box-shadow: 0 1px 2px black; }')).toEqual(['shadow', 'color'])
    expect(rules('a.tsx', `<div style={{ boxShadow: '0 1px 2px black' }} />`)).toEqual(['shadow', 'color'])
    expect(rules('a.css', '.x { box-shadow: 0 1px 2px 0; }')).toEqual(['shadow'])
  })

  test('token shadows and none pass', () => {
    expect(rules('a.tsx', tsx('shadow-(--shadow-float) shadow-none'))).toEqual([])
    expect(rules('a.css', '.x { box-shadow: var(--shadow-card); }')).toEqual([])
    expect(rules('a.css', '.x { box-shadow: none; }')).toEqual([])
  })
})

describe('lint:tokens — spacing (arbitrary values only)', () => {
  test('bracketed padding, margin, gap and space values are caught', () => {
    expect(rules('a.tsx', tsx('p-[13px]'))).toEqual(['spacing'])
    expect(rules('a.tsx', tsx('px-[0.3rem]'))).toEqual(['spacing'])
    expect(rules('a.tsx', tsx('mt-[7px]'))).toEqual(['spacing'])
    expect(rules('a.tsx', tsx('-mx-[2px]'))).toEqual(['spacing'])
    expect(rules('a.tsx', tsx('gap-[10px]'))).toEqual(['spacing'])
    expect(rules('a.tsx', tsx('gap-x-[1.5em]'))).toEqual(['spacing'])
    expect(rules('a.tsx', tsx('space-y-[5px]'))).toEqual(['spacing'])
    expect(rules('a.tsx', tsx('ps-[3px] me-[3px]'))).toEqual(['spacing', 'spacing'])
    expect(rules('a.tsx', tsx('scroll-mt-[72px]'))).toEqual(['spacing'])
  })

  test('bracketed inset and position values are caught, including negatives and percentages', () => {
    expect(rules('a.tsx', tsx('inset-[3px]'))).toEqual(['spacing'])
    expect(rules('a.tsx', tsx('inset-x-[10px]'))).toEqual(['spacing'])
    expect(rules('a.tsx', tsx('top-[50%] left-[50%]'))).toEqual(['spacing', 'spacing'])
    expect(rules('a.tsx', tsx('after:bottom-[-5px]'))).toEqual(['spacing'])
    expect(rules('a.tsx', tsx('-right-[4px] start-[1px] end-[1px]'))).toEqual(['spacing', 'spacing', 'spacing'])
  })

  test('variants in front do not hide it', () => {
    expect(rules('a.tsx', tsx('md:hover:p-[13px]'))).toEqual(['spacing'])
    expect(rules('a.tsx', tsx('group-data-[orientation=horizontal]/tabs:after:bottom-[-5px]'))).toEqual(['spacing'])
    expect(rules('a.css', '.x { @apply p-[13px]; }')).toEqual(['spacing'])
  })

  test('the fixed Tailwind scale passes (it is the same 4px step as the --space-* tokens)', () => {
    expect(
      rules(
        'a.tsx',
        tsx(
          'p-4 px-2.5 py-0.5 -mx-1 mt-auto gap-2 gap-x-1.5 space-y-3 inset-0 inset-x-0 top-4 top-1/2 left-1/2 -bottom-1 p-px',
        ),
      ),
    ).toEqual([])
  })

  test('token references pass', () => {
    expect(rules('a.tsx', tsx('p-(--space-4) gap-(--size-gap) px-[var(--size-page-pad)] top-(--size-bar)'))).toEqual([])
  })

  test('other bracketed utilities are not spacing: sizes, transforms, data and aria selectors', () => {
    expect(rules('a.tsx', tsx('min-w-[8rem] max-h-[300px] h-[calc(100%-1px)] translate-x-[-50%] w-[72px]'))).toEqual([])
    expect(
      rules('a.tsx', tsx('data-[state=open]:p-4 has-data-[slot=card-action]:grid-cols-[1fr_auto] [&_svg]:size-4')),
    ).toEqual([])
    expect(rules('a.tsx', tsx('data-[side=bottom]:slide-in-from-top-2 group-data-[inset]:pl-8'))).toEqual([])
  })

  test('lint-tokens-ignore with a reason still works for spacing', () => {
    expect(rules('a.tsx', `// lint-tokens-ignore: aligns with a 1px hairline\n${tsx('mt-[1px]')}`)).toEqual([])
  })
})

describe('lint:tokens — scope', () => {
  test('class rules look inside string literals only, so identifiers are not flagged', () => {
    expect(rules('a.ts', 'const shadow = rounded + text')).toEqual([])
    expect(rules('a.tsx', 'function rounded() { return shadow }')).toEqual([])
  })

  test('comments are ignored', () => {
    expect(rules('a.tsx', `// use #fff or rounded-[4px] here\nconst x = 1`)).toEqual([])
    expect(rules('a.css', '/* color: #fff */\n.x { color: var(--color-text); }')).toEqual([])
  })

  test('reports file, line and column', () => {
    const [v] = lintSource('pkg/a.tsx', `\n\n  const c = '#abcdef'`)
    expect([v.file, v.line, v.column, v.found]).toEqual(['pkg/a.tsx', 3, 14, '#abcdef'])
  })

  test('lint-tokens-ignore with a reason silences that line or the next; without a reason it does not', () => {
    expect(rules('a.tsx', `// lint-tokens-ignore: third-party brand colour\nconst c = '#abcdef'`)).toEqual([])
    expect(rules('a.tsx', `const c = '#abcdef' // lint-tokens-ignore: brand`)).toEqual([])
    expect(rules('a.tsx', `// lint-tokens-ignore:\nconst c = '#abcdef'`)).toEqual(['color'])
    expect(rules('a.tsx', `// lint-tokens-ignore: brand\nconst ok = 1\nconst c = '#abcdef'`)).toEqual(['color'])
  })

  test('@apply lines in CSS are checked like class lists', () => {
    expect(rules('a.css', '.x { @apply rounded-[3px] text-sm; }')).toEqual(['radius', 'font-size'])
    expect(rules('a.css', '.x { @apply border-border text-body; }')).toEqual([])
  })

  test('the token file itself and tests are out of scope; components and CSS are in', () => {
    const files = targetFiles()
    expect(files).not.toContain('packages/web/src/tokens/tokens.css')
    expect(files.some((f) => f.endsWith('.test.ts') || f.endsWith('.test.tsx'))).toBe(false)
    expect(files).toContain('packages/web/src/tailwind.css')
    expect(files).toContain('packages/web/src/components/ui/button.tsx')
    expect(files).toContain('packages/web/index.html')
  })
})

describe('lint:tokens — CSS colour names (review R2)', () => {
  test('a colour name in a style object is caught', () => {
    expect(rules('a.tsx', `<div style={{ color: 'red' }} />`)).toEqual(['color'])
    expect(rules('a.tsx', `<div style={{ background: 'white' }} />`)).toEqual(['color'])
    expect(rules('a.tsx', `<div style={{ backgroundColor: "black" }} />`)).toEqual(['color'])
    expect(rules('a.tsx', 'const style = { borderColor: `rebeccapurple`, outlineColor: "navy" }')).toEqual([
      'color',
      'color',
    ])
    expect(rules('a.tsx', `<div style={{ border: '1px solid red' }} />`)).toEqual(['color'])
    expect(rules('a.tsx', `<div style={{ boxShadow: 'none', color: 'Red' }} />`)).toEqual(['color'])
  })

  test('a colour name in an SVG attribute is caught', () => {
    expect(rules('a.tsx', `<path fill="red" stroke={'black'} />`)).toEqual(['color', 'color'])
  })

  test('a colour name in CSS is caught, in any colour-bearing property', () => {
    expect(rules('a.css', '.x { color: red; }')).toEqual(['color'])
    expect(rules('a.css', '.x { background: white; }')).toEqual(['color'])
    expect(rules('a.css', '.x { background-color: WHITE; }')).toEqual(['color'])
    expect(rules('a.css', '.x { border: 1px solid black; }')).toEqual(['color'])
    expect(rules('a.css', '.x { border-bottom-color: gray; outline: 2px solid blue; }')).toEqual(['color', 'color'])
    expect(rules('a.css', '.x { fill: tomato; stroke: grey; caret-color: orange; }')).toEqual([
      'color',
      'color',
      'color',
    ])
    expect(rules('a.css', '.x { background-image: linear-gradient(red, transparent); }')).toEqual(['color'])
    expect(rules('a.css', ':root { --my-accent: hotpink; }')).toEqual(['color'])
  })

  test('a colour name as an arbitrary Tailwind value is caught', () => {
    expect(rules('a.tsx', tsx('bg-[red] text-[white]'))).toEqual(['color', 'color'])
  })

  test('transparent, currentColor and the CSS-wide keywords pass', () => {
    for (const value of [
      'transparent',
      'currentColor',
      'currentcolor',
      'inherit',
      'initial',
      'unset',
      'revert',
      'none',
    ]) {
      expect(rules('a.css', `.x { color: ${value}; background: ${value}; border-color: ${value}; }`)).toEqual([])
      expect(rules('a.tsx', `<div style={{ color: '${value}', background: '${value}' }} />`)).toEqual([])
    }
    expect(rules('a.tsx', `<path fill="none" stroke="currentColor" />`)).toEqual([])
  })

  test('token names that contain a colour word pass', () => {
    const css = '.x { color: var(--color-on-person); background: var(--brand-red); border: 1px solid var(--white); }'
    expect(rules('a.css', css)).toEqual([])
    expect(rules('a.tsx', `<div style={{ color: 'var(--color-red)' }} />`)).toEqual([])
    expect(rules('a.tsx', tsx('bg-(--color-sticky-sakura) text-(--tan)'))).toEqual([])
  })

  test('colour words outside a colour value are not flagged', () => {
    expect(rules('a.tsx', `const label = 'red'; const tone = { name: 'white' }`)).toEqual([])
    expect(rules('a.tsx', `<p title="orange juice">tan lines, snow, gold</p>`)).toEqual([])
    expect(rules('a.css', '.red-team { display: grid; } .white { margin: 0; }')).toEqual([])
    expect(rules('a.css', '.x { content: "red"; grid-area: gold; }')).toEqual([])
    expect(rules('a.tsx', tsx('text-balance whitespace-nowrap bg-background'))).toEqual([])
    expect(rules('a.ts', `const colour = pickColor('red')`)).toEqual([])
    expect(rules('a.tsx', `<Icon color="primary" /> // a component prop naming a token`)).toEqual([])
  })

  test('the ignore marker still needs a reason', () => {
    expect(rules('a.css', '/* lint-tokens-ignore: print stylesheet */\n.x { color: black; }')).toEqual([])
    expect(rules('a.css', '/* lint-tokens-ignore: */\n.x { color: black; }')).toEqual(['color'])
    expect(rules('a.tsx', `{/* lint-tokens-ignore: */}\n<i style={{ color: 'red' }} />`)).toEqual(['color'])
  })
})
