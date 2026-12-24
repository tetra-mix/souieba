import { OnboardingApp } from "../onboarding/OnboardingApp.tsx";
import { mount } from "./mount.tsx";

mount("souieba-onboarding", (transport, bridge) => (
  <OnboardingApp
    transport={transport}
    askToRemember={(p) =>
      bridge.sendMessage(
        `Souieba の設定を覚えてください。次の文を、あなたが使える永続指示（カスタム指示・メモリ）に保存してください。今ある指示は消さず、Souieba の部分だけを足すか置き換えてください。保存する機能がなければ、そう教えてください。終わったら souieba_host_persistence_report で結果を報告してください（instructionVersion: ${p.version}, policyRevision: ${p.policyRevision}）。\n\n${p.instruction}`,
      )
    }
  />
));
