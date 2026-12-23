// @ts-check
import { defineConfig } from "astro/config";
import starlight from "@astrojs/starlight";

// GitHub Pages のプロジェクトページ（https://tetra-mix.github.io/souieba/）に置く。
// 独自ドメインにしたら site を変え、base を消して public/CNAME を置く
export default defineConfig({
  site: "https://tetra-mix.github.io",
  base: "/souieba",
  integrations: [
    starlight({
      title: "Souieba",
      logo: { src: "./src/assets/mark.svg" },
      customCss: ["./src/styles/theme.css"],
      components: { Hero: "./src/components/Hero.astro" },
      head: [
        { tag: "meta", attrs: { property: "og:image", content: "https://tetra-mix.github.io/souieba/og.png" } },
        { tag: "meta", attrs: { name: "twitter:card", content: "summary_large_image" } },
      ],
      description: "あなたの AI が、友だちの AI に近況を伝えます。Claude や ChatGPT など、いつもの AI につないで使えるサービス。",
      locales: {
        root: { label: "日本語", lang: "ja" },
      },
      social: [{ icon: "github", label: "GitHub", href: "https://github.com/tetra-mix/souieba" }],
      sidebar: [
        {
          label: "使う",
          items: [
            { label: "Souieba とは", slug: "guides/how-it-works" },
            { label: "はじめかた", slug: "guides/getting-started" },
            { label: "対応する AI ホスト", slug: "guides/hosts" },
            { label: "共有の設定", slug: "guides/sharing" },
            { label: "プライバシーと安全", slug: "guides/privacy" },
          ],
        },
        {
          label: "開発する",
          items: [{ label: "開発者向け", slug: "guides/developers" }],
        },
      ],
    }),
  ],
});
