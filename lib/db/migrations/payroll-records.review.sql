-- Employee setup for the disposable payroll preview.
CREATE TABLE public.payroll_employees (
  company_id uuid NOT NULL REFERENCES public.companies(id),
  id uuid NOT NULL CHECK (id::text ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab]'),
  name text NOT NULL CHECK (
    char_length(name) >= 1 AND char_length(name) <= 120
    AND name = btrim(name) AND name !~ U&'[\0001-\001F\007F-\009F]'
  ),
  payroll_number text NOT NULL CHECK (payroll_number ~ '^[A-Z0-9][A-Z0-9_-]{0,31}$'),
  start_date date NOT NULL CHECK (start_date BETWEEN DATE '1900-01-01' AND DATE '2199-12-31'),
  created_by_employee_command boolean NOT NULL DEFAULT false,
  PRIMARY KEY (company_id, id),
  UNIQUE (company_id, payroll_number)
);
ALTER TABLE public.payroll_employees OWNER TO ledgerly_canonical_owner;
REVOKE ALL ON TABLE public.payroll_employees FROM PUBLIC, ledgerly_api;
GRANT SELECT ON public.payroll_employees TO ledgerly_api;

CREATE FUNCTION public.ledgerly_create_payroll_employee(c uuid, a text, e uuid, n text, p text, d date)
RETURNS text LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog AS $$
DECLARE
  member_count integer;
  actor_role text;
  existing public.payroll_employees%ROWTYPE;
  receipt_id uuid := gen_random_uuid();
  returned_id uuid;
BEGIN
  IF c IS NULL OR e IS NULL OR a IS NULL OR a !~ '^[A-Za-z0-9_-]{1,200}$' THEN
    RETURN 'denied';
  END IF;
  PERFORM id FROM public.companies WHERE id = c FOR UPDATE;
  IF NOT FOUND THEN RETURN 'denied'; END IF;
  SELECT count(*), min(role) FILTER (WHERE is_active IS TRUE)
    INTO member_count, actor_role FROM (
      SELECT role, is_active FROM public.company_users WHERE company_id = c AND user_id = a ORDER BY id FOR UPDATE
    ) membership;
  IF member_count <> 1 OR actor_role IS NULL OR actor_role NOT IN ('owner', 'payroll_preparer') THEN
    RETURN 'denied';
  END IF;

  -- EXECUTE can be invoked without the HTTP wrapper. Verify append-only evidence
  -- for the runtime role explicitly because current_user here is the definer.
  IF NOT EXISTS (
    SELECT 1 FROM pg_class ac JOIN pg_trigger t ON t.tgrelid = ac.oid JOIN pg_proc fn ON fn.oid = t.tgfoid
    WHERE ac.oid = 'public.accounting_audit_events'::regclass AND ac.relkind = 'r'
      AND ac.relowner = 'ledgerly_canonical_owner'::regrole
      AND has_table_privilege('ledgerly_api', ac.oid, 'SELECT')
      AND has_table_privilege('ledgerly_api', ac.oid, 'INSERT')
      AND NOT has_table_privilege('ledgerly_api', ac.oid, 'UPDATE,DELETE,TRUNCATE')
      AND NOT has_any_column_privilege('ledgerly_api', ac.oid, 'UPDATE')
      AND t.tgname = 'ledgerly_accounting_audit_events_guard' AND t.tgenabled = 'A'
      AND t.tgtype = 27 AND t.tgqual IS NULL AND octet_length(t.tgargs) = 0
      AND fn.proname = 'ledgerly_canonical_append_only_guard' AND fn.proowner = ac.relowner
      AND regexp_replace(fn.prosrc, '[[:space:]]', '', 'g')
        = 'BEGINRAISEEXCEPTIONUSINGERRCODE=''P0001'',MESSAGE=''canonicalaccountingevidenceisappend-only'';END;'
  ) THEN RAISE EXCEPTION 'Employee creation audit unavailable'; END IF;

  -- A new directory entry cannot silently attach to an older pay or bank record.
  IF NOT EXISTS (SELECT 1 FROM public.payroll_employees WHERE company_id = c AND id = e) AND (
    EXISTS (SELECT 1 FROM public.employee_pay_records WHERE company_id = c AND employee_id = e)
    OR EXISTS (SELECT 1 FROM public.employee_bank_details WHERE company_id = c AND employee_id = e)
  ) THEN RETURN 'conflict'; END IF;

  INSERT INTO public.payroll_employees(company_id, id, name, payroll_number, start_date, created_by_employee_command)
    VALUES (c, e, n, p, d, true) ON CONFLICT DO NOTHING;
  IF FOUND THEN
    INSERT INTO public.accounting_audit_events
      (id, company_id, action, outcome, target_type, target_id, actor_type, actor_id, capability, context)
      VALUES (receipt_id, c, 'payroll_employee_create', 'allowed', 'payroll_employee', e::text,
        'user', a, 'payroll.prepare', jsonb_build_object('contract','payroll-employee.v1','role',actor_role))
      RETURNING id INTO returned_id;
    IF returned_id IS DISTINCT FROM receipt_id THEN RAISE EXCEPTION 'Employee creation audit unavailable'; END IF;
    RETURN 'created';
  END IF;
  SELECT * INTO existing FROM public.payroll_employees WHERE company_id = c AND id = e;
  IF FOUND AND existing.created_by_employee_command AND (existing.name, existing.payroll_number, existing.start_date) = (n, p, d)
     AND EXISTS (SELECT 1 FROM public.accounting_audit_events
       WHERE company_id = c AND action = 'payroll_employee_create' AND outcome = 'allowed'
         AND target_type = 'payroll_employee' AND target_id = e::text AND actor_type = 'user' AND actor_id = a
         AND capability = 'payroll.prepare' AND context->>'contract' = 'payroll-employee.v1') THEN
    RETURN 'replayed';
  END IF;
  RETURN 'conflict';
END $$;
ALTER FUNCTION public.ledgerly_create_payroll_employee(uuid,text,uuid,text,text,date) OWNER TO ledgerly_canonical_owner;
REVOKE ALL ON FUNCTION public.ledgerly_create_payroll_employee(uuid,text,uuid,text,text,date) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.ledgerly_create_payroll_employee(uuid,text,uuid,text,text,date) TO ledgerly_api;
