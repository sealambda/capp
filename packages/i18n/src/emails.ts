import { m } from "./generated/messages.js";
import { getTextDirection, type Locale } from "./generated/runtime.js";

/**
 * `locale` is required: emails are sent from background tasks and are read by the recipient, so
 * the language must never come from whichever request happens to trigger them.
 */
type Options = { locale: Locale };

/** A name someone typed, as it may go into a subject line: one line, of a name's length. */
const oneLine = (name: string) => name.replace(/\s+/g, " ").trim().slice(0, 80);

const escapeHtml = (value: string) => value.replace(/[&<>"']/g, (char) => `&#${char.charCodeAt(0)};`);

/** One call-to-action email. `intro` may contain user-controlled text (names), so it is escaped. */
function actionEmail({ locale }: Options, subject: string, intro: string, action: string, url: string) {
  return {
    subject,
    text: `${intro}\n\n${action}: ${url}\n`,
    html: `<div lang="${locale}" dir="${getTextDirection(locale)}"><p>${escapeHtml(intro)}</p><p><a href="${escapeHtml(url)}">${escapeHtml(action)}</a></p></div>`,
  };
}

export const verificationEmail = (input: { name: string; url: string }, options: Options) =>
  actionEmail(
    options,
    m.email_verify_subject({}, options),
    m.email_greeting({ name: oneLine(input.name) }, options),
    m.email_verify_action({}, options),
    input.url,
  );

export const resetPasswordEmail = (input: { name: string; url: string }, options: Options) =>
  actionEmail(
    options,
    m.email_reset_subject({}, options),
    m.email_greeting({ name: oneLine(input.name) }, options),
    m.email_reset_action({}, options),
    input.url,
  );

export const invitationEmail = (input: { inviterName: string; orgName: string; url: string }, options: Options) => {
  const names = { inviterName: oneLine(input.inviterName), orgName: oneLine(input.orgName) };
  return actionEmail(
    options,
    m.email_invite_subject(names, options),
    m.email_invite_intro(names, options),
    m.invitation_accept({}, options),
    input.url,
  );
};

export const magicLinkEmail = (input: { url: string }, options: Options) =>
  actionEmail(
    options,
    m.email_magic_link_subject({}, options),
    m.email_magic_link_intro({}, options),
    m.email_magic_link_action({}, options),
    input.url,
  );

export const medicalCertReviewedEmail = (
  input: {
    orgName: string;
    decision: "approved" | "rejected";
    expiresOn?: string | undefined;
    reason?: string | undefined;
    url: string;
  },
  options: Options,
) => {
  const orgName = oneLine(input.orgName);
  if (input.decision === "approved") {
    return actionEmail(
      options,
      m.email_cert_approved_subject({ orgName }, options),
      m.email_cert_approved_intro({ orgName, expiresOn: input.expiresOn ?? "" }, options),
      m.email_cert_action({}, options),
      input.url,
    );
  }
  return actionEmail(
    options,
    m.email_cert_rejected_subject({ orgName }, options),
    m.email_cert_rejected_intro({ orgName, reason: oneLine(input.reason ?? "") }, options),
    m.email_cert_action({}, options),
    input.url,
  );
};

export const alreadyMemberNoticeEmail = (input: { orgName: string; portalUrl: string }, options: Options) => {
  const orgName = oneLine(input.orgName);
  return actionEmail(
    options,
    m.email_already_member_subject({ orgName }, options),
    m.email_already_member_intro({ orgName }, options),
    m.email_cert_action({}, options),
    input.portalUrl,
  );
};

export const requestReceivedEmail = (input: { orgName: string; name: string }, options: Options) => {
  const orgName = oneLine(input.orgName);
  const name = oneLine(input.name);
  const subject = m.email_req_received_subject({ orgName }, options);
  const intro = m.email_req_received_intro({ orgName, name }, options);
  return {
    subject,
    text: `${intro}\n`,
    html: `<div lang="${options.locale}" dir="${getTextDirection(options.locale)}"><p>${escapeHtml(intro)}</p></div>`,
  };
};

export const requestApprovedEmail = (
  input: {
    orgName: string;
    name: string;
    amountEur: string;
    causale: string;
    iban?: string | undefined;
    accountHolder?: string | undefined;
    portalUrl: string;
  },
  options: Options,
) => {
  const orgName = oneLine(input.orgName);
  const name = oneLine(input.name);
  const bankDetails = input.iban
    ? ` IBAN: ${oneLine(input.iban)}${input.accountHolder ? ` (${oneLine(input.accountHolder)})` : ""}.`
    : "";
  return actionEmail(
    options,
    m.email_req_approved_subject({ orgName }, options),
    m.email_req_approved_intro(
      { orgName, name, amountEur: input.amountEur, causale: oneLine(input.causale), bankDetails },
      options,
    ),
    m.email_cert_action({}, options),
    input.portalUrl,
  );
};

export const requestRejectedEmail = (input: { orgName: string; name: string; reason: string }, options: Options) => {
  const orgName = oneLine(input.orgName);
  const name = oneLine(input.name);
  const reason = oneLine(input.reason);
  const subject = m.email_req_rejected_subject({ orgName }, options);
  const intro = m.email_req_rejected_intro({ orgName, name, reason }, options);
  return {
    subject,
    text: `${intro}\n`,
    html: `<div lang="${options.locale}" dir="${getTextDirection(options.locale)}"><p>${escapeHtml(intro)}</p></div>`,
  };
};
