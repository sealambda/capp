import { translateDomainError } from "@capp/i18n/errors";
import { m } from "@capp/i18n/messages";
import { getLocale, isLocale, locales, setLocale } from "@capp/i18n/runtime";
import { buttonVariants } from "@capp/ui/components/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuTrigger,
} from "@capp/ui/components/dropdown-menu";
import { Languages } from "lucide-react";
import { toast } from "sonner";
import { client } from "~/lib/orpc.ts";

/** Each language under its own name ("Italiano", not "Italian"), so it is readable from any other. */
function nameOf(locale: string) {
  const name = new Intl.DisplayNames(locale, { type: "language" }).of(locale) ?? locale;
  // Some locales write language names in lowercase ("italiano"); as a menu entry it is capitalized.
  return name.charAt(0).toLocaleUpperCase(locale) + name.slice(1);
}

/** The choices, for a menu that already exists (the account menu). `persist` also saves it on the signed-in user. */
export function LanguageMenuItems({ persist = false }: { persist?: boolean }) {
  async function change(next: string) {
    if (!isLocale(next)) return;
    try {
      if (persist) await client.user.updateLocale({ locale: next });
    } catch (error) {
      toast.error(translateDomainError(error));
      return;
    }
    // Writes the cookie and reloads: the server renders the next page in the new language, so
    // what it sends and what the browser hydrates cannot disagree.
    setLocale(next);
  }
  return (
    <DropdownMenuRadioGroup value={getLocale()} onValueChange={(next) => void change(next)}>
      {locales.map((locale) => (
        <DropdownMenuRadioItem key={locale} value={locale} lang={locale}>
          {nameOf(locale)}
        </DropdownMenuRadioItem>
      ))}
    </DropdownMenuRadioGroup>
  );
}

/** Standalone switcher for signed-out pages (landing, auth): it only sets the cookie. */
export function LanguageSwitcher() {
  const current = nameOf(getLocale());
  return (
    <DropdownMenu>
      <DropdownMenuTrigger
        className={buttonVariants({ variant: "ghost", size: "sm" })}
        aria-label={`${m.language()}: ${current}`}
      >
        <Languages aria-hidden /> {current}
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end">
        <LanguageMenuItems />
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
