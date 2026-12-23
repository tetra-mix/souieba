/** 初期設定のツール（souieba_onboarding_*）の結果（apps/server/src/services/onboarding.ts の OnboardingView と同じ形） */
export type OnboardingOption = { id: string; label: string; description?: string };
export type Summary = { label: string; value: string }[];

export type OnboardingView = {
  sessionId: string;
  revision: number;
  status: "in_progress" | "sharing_configured" | "completed";
  step: {
    id: string;
    current: number;
    total: number;
    title: string;
    description?: string;
    inputType: "single_choice" | "text" | "review" | "persistence";
    options: OnboardingOption[];
    customInput?: { label: string; placeholder?: string; maxLength: number; defaults?: Record<string, string> };
    summary?: Summary;
    canGoBack: boolean;
  };
  persistence?: { version: number; policyRevision: number; instruction: string };
  persistenceStatus?: "unknown" | "pending" | "host_reported" | "user_confirmed" | "unverified" | "skipped" | "unsupported";
  inviteUrl?: string;
};

/** 1画面ぶんの操作。answer は成功したときだけ次の画面に進む */
export type StepProps = {
  view: OnboardingView;
  busy: boolean;
  answer: (optionId: string, customValue?: string) => Promise<OnboardingView | undefined>;
};
