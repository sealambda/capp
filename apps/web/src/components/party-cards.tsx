import { formatDay } from "@capp/i18n/bookkeeping";
import { m } from "@capp/i18n/messages";
import { Badge } from "@capp/ui/components/badge";
import { Button } from "@capp/ui/components/button";
import { FieldLabel, Field as FieldRow } from "@capp/ui/components/field";
import { Input } from "@capp/ui/components/input";
import { useMutation } from "@tanstack/react-query";
import { useState } from "react";
import { toast } from "sonner";
import { Nothing, showError, useRefreshBooks } from "~/components/bookkeeping.tsx";
import { useCardName } from "~/components/membership.tsx";
import { Line, lines, type Profile, Section } from "~/components/party-section.tsx";
import { client } from "~/lib/orpc.ts";

export function CardsTab({ orgSlug, profile, officer }: { orgSlug: string; profile: Profile; officer: boolean }) {
  const refresh = useRefreshBooks();
  const cardName = useCardName(orgSlug);
  const [guardianName, setGuardianName] = useState(profile.memberRecord?.guardianName ?? "");
  const [initiative, setInitiative] = useState(profile.memberRecord?.initiative ?? "");
  const [privacyVersion, setPrivacyVersion] = useState(profile.memberRecord?.privacyNoticeVersion ?? "");
  const saveMemberRecord = useMutation({
    mutationFn: () =>
      client.directory.updateParty({
        orgSlug,
        id: profile.id,
        memberRecord: {
          guardianName: guardianName || null,
          initiative: initiative || null,
          privacyNoticeVersion: privacyVersion || null,
        },
      }),
    onError: showError,
    onSuccess: async () => {
      await refresh();
      toast.success(m.dir_saved());
    },
  });
  return (
    <>
      <Section title={m.crm_member_record_title()}>
        <div className="grid gap-3">
          {profile.memberRecord?.statuteAcceptedAt && (
            <p className="text-muted-foreground text-sm">
              {m.crm_statute_accepted()}:{" "}
              {formatDay(new Date(profile.memberRecord.statuteAcceptedAt).toISOString().slice(0, 10))}
            </p>
          )}
          <div className="grid gap-3 sm:grid-cols-3">
            <FieldRow>
              <FieldLabel>{m.crm_guardian_name()}</FieldLabel>
              <Input disabled={!officer} value={guardianName} onChange={(e) => setGuardianName(e.target.value)} />
            </FieldRow>
            <FieldRow>
              <FieldLabel>{m.crm_initiative()}</FieldLabel>
              <Input disabled={!officer} value={initiative} onChange={(e) => setInitiative(e.target.value)} />
            </FieldRow>
            <FieldRow>
              <FieldLabel>{m.crm_privacy_version()}</FieldLabel>
              <Input disabled={!officer} value={privacyVersion} onChange={(e) => setPrivacyVersion(e.target.value)} />
            </FieldRow>
          </div>
          {officer && (
            <Button
              variant="outline"
              size="sm"
              className="justify-self-start"
              disabled={saveMemberRecord.isPending}
              onClick={() => void saveMemberRecord.mutate()}
            >
              {m.dir_save()}
            </Button>
          )}
        </div>
      </Section>
      <Section title={m.dir_memberships()}>
        {profile.memberships.length === 0 ? (
          <Nothing>{m.dir_none()}</Nothing>
        ) : (
          <ul className={lines}>
            {profile.memberships.map((card) => (
              <Line
                key={card.id}
                title={
                  <span className="flex flex-wrap items-center gap-2">
                    <span>{m.dir_card({ card: cardName(card.cardType), year: card.seasonYear })}</span>
                    <Badge variant={card.status === "active" ? "secondary" : "outline"}>
                      {card.status === "active" ? m.mem_status_active() : m.mem_status_pending_payment()}
                    </Badge>
                    {card.federationStatus !== "not_applicable" && (
                      <Badge variant="outline">
                        {card.federationStatus === "issued" && card.externalCardNumber
                          ? card.externalCardNumber
                          : m.mem_status_to_issue()}
                      </Badge>
                    )}
                  </span>
                }
              >
                <span className="text-muted-foreground">
                  {formatDay(card.validFrom)} – {formatDay(card.validTo)}
                </span>
              </Line>
            ))}
          </ul>
        )}
      </Section>
      <Section title={m.portal_tab_certs()}>
        <div className="flex flex-wrap items-center gap-2">
          <Badge variant={profile.medicalCert.valid ? "secondary" : "outline"}>
            {profile.medicalCert.status === "valid"
              ? m.med_status_valid()
              : profile.medicalCert.status === "expiring_soon"
                ? m.med_status_expiring_soon()
                : profile.medicalCert.status === "pending_review"
                  ? m.med_status_pending_review()
                  : profile.medicalCert.status === "expired"
                    ? m.med_status_expired()
                    : profile.medicalCert.status === "rejected"
                      ? m.med_status_rejected()
                      : m.med_status_missing()}
          </Badge>
          {profile.medicalCert.expiresOn && (
            <span className="text-muted-foreground text-sm">
              {m.med_expires_on()}: {formatDay(profile.medicalCert.expiresOn)}
            </span>
          )}
        </div>
      </Section>
      <Section title={m.crs_title()}>
        {profile.enrollments.length === 0 ? (
          <Nothing>{m.dir_none()}</Nothing>
        ) : (
          <ul className={lines}>
            {profile.enrollments.map((enrollment) => (
              <Line
                key={enrollment.id}
                title={
                  <span className="flex flex-wrap items-center gap-2">
                    <span>{enrollment.courseName}</span>
                    {(enrollment.variantName || enrollment.variant) && (
                      <Badge variant="outline">{enrollment.variantName ?? enrollment.variant}</Badge>
                    )}
                  </span>
                }
              >
                {enrollment.startDate && (
                  <span className="text-muted-foreground">{formatDay(enrollment.startDate)}</span>
                )}
              </Line>
            ))}
          </ul>
        )}
      </Section>
    </>
  );
}
