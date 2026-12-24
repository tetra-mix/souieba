import type { Me } from "../lib/api.ts";
import { navigate } from "../lib/router.ts";
import { Button, Card, Link, PageTitle } from "../ui/kit.tsx";

export function Home({ me, registration }: { me: Me | null; registration: "open" | "invite" | "closed" }) {
  return (
    <>
      <PageTitle lead="あなたの AI が、友だちの AI に近況を伝えます。何をだれに届けるかは、あなたが決めます。">Souieba</PageTitle>
      <Card>
        {me ? (
          <div className="flex flex-col gap-4">
            <p className="m-0">{me.displayName} さんとしてログインしています。</p>
            <div className="flex flex-wrap gap-3">
              <Button onClick={() => navigate("/start")}>近況の共有をはじめる</Button>
              <Button variant="secondary" onClick={() => navigate("/settings")}>
                共有の設定
              </Button>
              <Button variant="secondary" onClick={() => navigate("/account")}>
                アカウント
              </Button>
            </div>
          </div>
        ) : (
          <div className="flex flex-col gap-4">
            <div className="flex flex-wrap gap-3">
              <Button onClick={() => navigate("/login")}>Passkey でログイン</Button>
              {registration !== "closed" && (
                <Button variant="secondary" onClick={() => navigate("/signup")}>
                  登録
                </Button>
              )}
            </div>
            {registration === "invite" && <p className="m-0 text-[15px] text-muted">Beta の登録は、友だちから届いた招待リンクから行えます。</p>}
          </div>
        )}
      </Card>
      <p className="mt-6 text-[15px] text-muted">
        使い方は <Link href="https://tetra-mix.github.io/souieba/">Souieba のサイト</Link> にあります。
      </p>
    </>
  );
}
