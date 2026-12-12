import "keyrune/css/keyrune.css";
import "mana-font/css/mana.css";
import "./globals.css";
import { AccountViewPreferences } from "@/components/AccountViewPreferences";
import { readViewPreferences } from "@/lib/view-preferences";
import { WorkflowDefaultsProvider } from "@/components/WorkflowDefaults";
import { parseCardView } from "@/lib/card-view";
import type { Metadata } from "next";
import type { ReactNode } from "react";
import { getRenderUser } from "@/lib/render-context";
import { getRenderUnreadCount } from "@/lib/render-context";
import { normalizeAppTheme } from "@/lib/themes";

const appName = process.env.NEXT_PUBLIC_APP_NAME || "MTG Inventory";

export async function generateMetadata(): Promise<Metadata> {
  const user = await getRenderUser();
  const unreadCount = user ? await getRenderUnreadCount(user.id) : 0;
  return {
    title: unreadCount > 0 ? `(${unreadCount}) ${appName}` : appName,
    description:
      "Multi-user Magic: The Gathering inventory and trading application",
  };
}

export default async function RootLayout({
  children,
}: {
  children: ReactNode;
}) {
  const user = await getRenderUser();
  const theme = normalizeAppTheme(user?.theme);

  return (
    <html lang="en" data-theme={theme}>
      <body>
        <AccountViewPreferences key={user?.id ?? "anonymous"} viewer={user?.id ?? null} initial={readViewPreferences(user?.viewPreferences)}>
        <WorkflowDefaultsProvider value={{
          cardView: parseCardView(user?.defaultCardView),
          scanOnlyWithSpace: user?.scanOnlyWithSpace ?? false,
          moveOnlyWithSpace: user?.moveOnlyWithSpace ?? false,
        }}>{children}</WorkflowDefaultsProvider>
        </AccountViewPreferences>
      </body>
    </html>
  );
}
