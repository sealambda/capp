import { m } from "@capp/i18n/messages";
import { buttonVariants } from "@capp/ui/components/button";
import { CodeXml } from "lucide-react";

/** AGPL section 13: whoever runs a modified capp has to point this at their own source. */
export const SOURCE_URL = "https://github.com/sealambda/capp";

/** For signed-out pages. Signed in, the account menu has it. */
export function SourceLink() {
  return (
    <a href={SOURCE_URL} target="_blank" rel="noreferrer" className={buttonVariants({ variant: "ghost", size: "sm" })}>
      <CodeXml aria-hidden /> {m.source_code()}
    </a>
  );
}
