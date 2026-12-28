-- ════════════════════════════════════════════════════════════════════════════
-- Consultation AGE 2027 — ouverture anticipée (décision d'Eric, 28/12/2026)
-- La consultation ouvre immédiatement au lieu du 2 janvier 2027.
-- La clôture reste fixée au 17 janvier 2027 à 23h59 (heure de Lomé, UTC+0).
-- Retour en arrière : update public.surveys set opens_at = '2027-01-02 00:00:00+00'
--                     where slug = 'age-2027';
-- ════════════════════════════════════════════════════════════════════════════

update public.surveys
   set opens_at   = now(),
       updated_at = now()
 where slug = 'age-2027'
   and not is_test;
