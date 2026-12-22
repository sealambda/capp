import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@capp/ui/components/card";
import { FieldDescription } from "@capp/ui/components/field";
import { Link } from "@tanstack/react-router";
import type { ReactNode } from "react";
import { LanguageSwitcher } from "./language-switcher.tsx";
import { Logo } from "./logo.tsx";
import { SourceLink } from "./source-link.tsx";

/** The frame of shadcn's login-03 block: the logo, a card on a muted page, a line under it. */
export function AuthCard(props: { title: string; description: ReactNode; children: ReactNode; footer?: ReactNode }) {
  return (
    <main className="flex min-h-svh flex-col items-center justify-center gap-6 bg-muted p-6 md:p-10">
      <div className="flex w-full max-w-sm flex-col gap-6">
        <Link to="/" className="self-center">
          <Logo />
        </Link>
        <Card>
          <CardHeader className="text-center">
            <CardTitle className="text-xl">
              <h1>{props.title}</h1>
            </CardTitle>
            <CardDescription>{props.description}</CardDescription>
          </CardHeader>
          <CardContent>{props.children}</CardContent>
        </Card>
        {/* A link in the footer is underlined by `FieldDescription`. */}
        {props.footer && <FieldDescription className="px-6 text-center">{props.footer}</FieldDescription>}
        <div className="flex justify-center">
          <LanguageSwitcher />
          <SourceLink />
        </div>
      </div>
    </main>
  );
}
