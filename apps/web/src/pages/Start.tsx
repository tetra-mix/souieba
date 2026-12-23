import type { Me } from "../lib/api.ts";
import { navigate } from "../lib/router.ts";
import { OnboardingApp } from "../onboarding/OnboardingApp.tsx";
import { webTransport } from "../settings/web-transport.ts";
import { Button, Card, Notice } from "../ui/kit.tsx";

/** 初期設定。AI ホストの中の画面（MCP Apps）と同じ流れを Web で行う */
export function Start({ me }: { me: Me }) {
  return (
    <Card>
      <OnboardingApp
        transport={webTransport}
        footer={
          <div className="flex flex-col gap-4">
            {me.agentConnections.length === 0 && (
              <Notice title="次に、AI をつなぎます">
                <p>アカウントの画面にある URL を、Claude や ChatGPT に追加してください。つなぐと、AI が近況を届け始めます。</p>
              </Notice>
            )}
            <div className="flex flex-wrap gap-3">
              <Button onClick={() => navigate("/account")}>{me.agentConnections.length === 0 ? "AI をつなぐ" : "アカウントへ"}</Button>
              <Button variant="secondary" onClick={() => navigate("/settings")}>
                共有の設定
              </Button>
            </div>
          </div>
        }
      />
    </Card>
  );
}
