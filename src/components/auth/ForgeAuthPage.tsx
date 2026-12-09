import { Geist } from "next/font/google";
import type { ComponentProps } from "react";
import type { SignIn } from "@clerk/nextjs";

/**
 * The frame and look of the sign-in and sign-up pages: the iOS app's colours and Geist,
 * with a light capsule as the main button. The colours live in globals.css (.forge-auth)
 * so they follow light and dark.
 */

const geist = Geist({ subsets: ["latin"], display: "swap" });

export const forgeAuthAppearance: ComponentProps<typeof SignIn>["appearance"] = {
  variables: {
    colorBackground: "var(--forge-auth-surface)",
    colorForeground: "var(--forge-auth-text)",
    colorMutedForeground: "var(--forge-auth-text-secondary)",
    colorPrimary: "var(--forge-auth-text)",
    colorPrimaryForeground: "var(--forge-auth-ground)",
    colorInput: "var(--forge-auth-ground)",
    colorInputForeground: "var(--forge-auth-text)",
    // Clerk draws outlines from this at low alpha, so it starts from the text colour.
    colorBorder: "var(--forge-auth-text)",
    colorNeutral: "var(--forge-auth-text)",
    colorDanger: "var(--forge-auth-red)",
    fontFamily: geist.style.fontFamily,
    borderRadius: "14px",
  },
  elements: {
    cardBox: { border: "1px solid var(--forge-auth-hairline)", boxShadow: "none" },
    formButtonPrimary: { borderRadius: 9999, minHeight: 44, fontWeight: 600, boxShadow: "none" },
    socialButtonsBlockButton: { borderRadius: 9999, minHeight: 44 },
    // Clerk's Apple mark is black; it needs to turn light on the dark card.
    socialButtonsProviderIcon__apple: { ".dark &": { filter: "invert(1)" } },
  },
};

export function ForgeAuthPage({ children }: { children: React.ReactNode }) {
  return (
    <div
      className={`forge-auth ${geist.className} flex min-h-screen items-center justify-center bg-[var(--forge-auth-ground)] p-4`}
    >
      {children}
    </div>
  );
}
