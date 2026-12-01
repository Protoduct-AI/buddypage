// 見本の頼み方（7種）。テストと、ブラウザーでの実測（T3a-7）の両方で使う。中身は架空の例。
// 試作C（board-sync/src/board/samples.ts）と同じ中身。外枠の重なり0・文字のはみ出し0 の判定は、この7種で見る。
import type { BoardRequest } from './types'

const LONG_JA =
  '棚卸しのときに、店ごとに棚の番号の付け方が違っていたため、同じ品物を2回数えてしまうことが何度もありました。来月からは、本部で決めた番号（A-01〜F-24）にそろえ、古い番号のシールは、はがしてから新しいものを貼ります。'

export const SAMPLES: Record<string, BoardRequest> = {
  // 1. セクション3つ＋付箋（画面の設計の例と同じ中身）
  sections: {
    title: '在庫しらべのふりかえり',
    layout: { type: 'row' },
    units: [
      {
        type: 'section',
        id: 'komatta',
        title: '困ったこと',
        color: 'pink',
        layout: { type: 'grid', columns: 2 },
        notes: [
          '棚の番号が店ごとに違う',
          '入荷の日に帳簿へ入れない',
          '数える人が毎回ちがう',
          '箱の中の数を開けて数えた',
          '返品の置き場が決まっていない',
          '夕方は人が足りない',
        ],
      },
      {
        type: 'section',
        id: 'umaku',
        title: 'うまくいったこと',
        color: 'green',
        layout: { type: 'row' },
        notes: ['2人1組で数えた', '売れ筋から先に数えた', '紙ではなくスマホで入れた'],
      },
      {
        type: 'section',
        id: 'kikitai',
        title: '聞きたいこと',
        color: 'yellow',
        notes: ['番号はどの店に合わせる？', '数え直しは月に何回？'],
      },
    ],
  },
  // 2. 流れ（矢印に言葉つき）
  flow: {
    title: '注文から出荷まで',
    units: [
      {
        type: 'flow',
        id: 'order-flow',
        title: 'ふだんの流れ',
        steps: [
          { id: 's1', text: '注文を受ける', label: '在庫あり' },
          { id: 's2', text: '在庫を引き当てる（倉庫 A → 倉庫 B の順）', label: '当日 15:00 まで' },
          { id: 's3', text: '箱に詰める' },
          { id: 's4', text: '送り状を出す', label: 'API で自動' },
          { id: 's5', text: '出荷する', color: 'purple' },
        ],
      },
      {
        type: 'flow',
        id: 'ret-flow',
        title: '返品（縦）',
        direction: 'column',
        steps: ['返品を受け付ける', { text: '品物を確かめる', label: '傷なし' }, '棚に戻す'],
      },
    ],
  },
  // 3. 年表
  timeline: {
    title: '来月の段取り',
    units: [
      {
        type: 'timeline',
        id: 'dandori',
        title: '12月',
        items: [
          { date: '12/2', title: '棚の番号の決まりを書く', owner: 'そうた' },
          { date: '12/5', title: '3つの店の棚に貼り直す', owner: 'はるか' },
          { date: '12/9', title: '入荷の日に入れる練習', owner: 'みお' },
          { date: '12/23', title: '売れ筋30品を数え直す', owner: 'はるか' },
          { date: '2027-01-08', title: 'ふりかえりの会（オンライン、Google Meet）', owner: '全員' },
          { date: '1/15', title: '次の計画を出す' },
        ],
      },
    ],
  },
  // 4. 混在（セクション、付箋、流れ、年表、文字）
  mixed: {
    title: '新しい受付アプリの相談 / Reception app kickoff',
    layout: { type: 'grid', columns: 2 },
    units: [
      {
        type: 'text',
        id: 'lead',
        text: 'このボードは、受付アプリ（v2.0）の最初の相談のまとめです。日本語と English が混ざっています。',
        width: 520,
      },
      { type: 'note', text: 'まず iPad だけ対応する', color: 'blue' },
      {
        type: 'section',
        title: 'やること (To do)',
        color: 'blue',
        notes: [
          'QRコードで受付',
          '担当者へ Slack で知らせる',
          { text: '来客の名札を印刷（Brother QL-820NWB）', color: 'purple' },
          '英語・中国語の表示',
          'オフラインでも動く',
        ],
      },
      {
        type: 'section',
        title: '決まっていないこと',
        color: 'yellow',
        layout: { type: 'column' },
        notes: ['料金は月額？ 買い切り？', '個人情報は何日で消す？'],
      },
      {
        type: 'flow',
        title: '受付の流れ',
        wrap: 3,
        steps: [
          { text: 'QR を見せる', label: '予約あり' },
          '名前を確かめる',
          { text: '担当者に知らせる', label: '30秒以内' },
          '名札を渡す',
          'ロビーで待つ',
        ],
      },
      {
        type: 'timeline',
        title: '日程',
        wrap: 2,
        items: [
          { date: '11/28', title: '画面の案', owner: 'デザイン' },
          { date: '12/12', title: '試作 (prototype)', owner: '開発' },
          { date: '1/20', title: '1店舗で試す', owner: '全員' },
        ],
      },
    ],
  },
  // 5. 付箋50枚の大きなボード
  big50: {
    title: 'アイデア出し（50枚）',
    units: [
      ...['集客', '商品', '接客', '店づくり', 'しくみ'].map((name, s) => ({
        type: 'section' as const,
        title: name,
        color: (['yellow', 'green', 'blue', 'pink', 'purple'] as const)[s],
        notes: Array.from(
          { length: 10 },
          (_, i) =>
            [
              `${name}の案 ${i + 1}`,
              `SNS に毎日1回のせる（${i + 1}）`,
              `常連さんに Thank you カードを書く`,
              `入口の看板を A1 サイズにする`,
              `レジ横に新商品を3つ置く`,
              `スタッフ全員で朝5分だけ話す`,
              `在庫は毎週金曜に数える`,
              `ポイントカードをアプリにする`,
              `雨の日は 10% 引き`,
              `Q&A を紙にして貼る`,
            ][(i + s) % 10]!,
        ),
      })),
    ],
  },
  // 6. 長い日本語の文
  longText: {
    title: '長い文の例',
    layout: { type: 'row' },
    units: [
      {
        type: 'section',
        title: '長い付箋が混ざったセクション（題も長めにして、枠の幅が題に足りるかを見る）',
        color: 'pink',
        notes: [
          LONG_JA,
          '短い付箋',
          'https://example.com/very/long/path/that-cannot-be-broken-at-spaces/and-keeps-going/index.html?query=1234567890',
          'Internationalization（国際化）と Localization（地域化）は別のもの。',
          '「かっこ」で始まり、（かっこ）で終わる文。句読点、。も続く……！？',
        ],
      },
      {
        type: 'flow',
        direction: 'column',
        steps: [
          { text: LONG_JA, label: 'この矢印の言葉も少し長くして、折り返しを確かめる' },
          '次の箱',
          { text: 'Supercalifragilisticexpialidocious-and-even-longer-word-without-any-space', label: 'OK' },
          '終わり',
        ],
      },
      { type: 'text', text: LONG_JA + LONG_JA, width: 420 },
      {
        type: 'timeline',
        direction: 'column',
        items: [
          { date: '2026年11月24日（火）午前10時〜午後3時', title: LONG_JA, owner: '本部の在庫管理チームと各店の店長' },
        ],
      },
    ],
  },
  // 7. 英語だけ
  english: {
    title: 'Quarterly planning',
    units: [
      {
        type: 'section',
        title: 'Wins',
        color: 'green',
        notes: [
          'Shipped the new onboarding flow',
          'Support response time dropped to 4h',
          'Zero downtime during the migration',
        ],
      },
      {
        type: 'section',
        title: 'Risks',
        color: 'pink',
        notes: ['Two key engineers are on leave in December', 'Vendor contract ends on Jan 31'],
      },
      { type: 'flow', steps: [{ text: 'Collect feedback', label: 'weekly' }, 'Prioritize', 'Build', 'Review & ship'] },
    ],
  },
}

/** 見本の名前（7種）。 */
export const SAMPLE_NAMES = Object.keys(SAMPLES)
