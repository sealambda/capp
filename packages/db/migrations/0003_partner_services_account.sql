-- The account a price's supplier shares are booked on, for the organizations that already keep books.
-- New ones get it from the seed (`packages/db/src/seed/it-asd.ts`).
INSERT INTO bk_accounts (id, organization_id, code, name, type, default_fiscal_nature, report_group, beancount_name)
SELECT 'acc_' || lower(hex(randomblob(16))), organization_id, '5070', 'Servizi di scuole e fornitori partner', 'expense',
  'institutional', 'uscite_attivita', 'Expenses:Attivita:Servizi-Partner'
FROM bk_accounts WHERE code = '5040'
ON CONFLICT DO NOTHING;
