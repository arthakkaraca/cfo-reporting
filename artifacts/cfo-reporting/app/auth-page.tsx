"use client";

import { SignIn, SignUp } from "@clerk/nextjs";

type AuthPageProps = {
  mode: "sign-in" | "sign-up";
  basePath: string;
  logoImageUrl: string;
};

const appearance = {
  variables: {
    colorPrimary: "#244b3d",
    colorForeground: "#202c26",
    colorMutedForeground: "#737d75",
    colorBackground: "#fbfaf6",
    colorInput: "#ffffff",
    colorInputForeground: "#202c26",
    colorDanger: "#a5443a",
    colorNeutral: "#dfe2d9",
    fontFamily: '"DM Sans", sans-serif',
    borderRadius: "10px",
  },
  options: {
    logoPlacement: "inside" as const,
    logoLinkUrl: "/",
    logoImageUrl: "",
    socialButtonsPlacement: "top" as const,
    socialButtonsVariant: "blockButton" as const,
  },
  elements: {
    rootBox: {
      width: "100%",
      display: "flex",
      justifyContent: "center",
    },
    cardBox: {
      width: "440px",
      maxWidth: "100%",
      overflow: "hidden",
      borderRadius: "16px",
      backgroundColor: "#fbfaf6",
      boxShadow: "0 24px 70px rgba(25, 57, 46, 0.13)",
    },
    card: {
      border: "0",
      boxShadow: "none",
      backgroundColor: "transparent",
    },
    footer: {
      border: "0",
      boxShadow: "none",
      backgroundColor: "transparent",
    },
  },
};

export function AuthPage({
  mode,
  basePath,
  logoImageUrl,
}: AuthPageProps) {
  const appearanceWithLogo = {
    ...appearance,
    options: {
      ...appearance.options,
      logoLinkUrl: `${basePath || ""}/`,
      logoImageUrl,
    },
  };

  return (
    <main
      style={{
        minHeight: "100dvh",
        display: "grid",
        placeItems: "center",
        padding: "32px 20px",
        background:
          "radial-gradient(ellipse at 50% 0%, rgba(220, 233, 223, 0.72), transparent 45%), #f5f4ed",
      }}
    >
      <div style={{ width: "100%", maxWidth: 440 }}>
        {mode === "sign-in" ? (
          <SignIn
            appearance={appearanceWithLogo}
            routing="path"
            path={`${basePath}/sign-in`}
            signUpUrl={`${basePath}/sign-up`}
          />
        ) : (
          <SignUp
            appearance={appearanceWithLogo}
            routing="path"
            path={`${basePath}/sign-up`}
            signInUrl={`${basePath}/sign-in`}
          />
        )}
      </div>
    </main>
  );
}