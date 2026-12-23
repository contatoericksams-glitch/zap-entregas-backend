-- Central NAVE: autenticação AAL2 e revisão documental completa.
-- Sem inserção de credenciais, aprovação automática, despacho ou movimentação financeira.
BEGIN;

-- Preserva os tipos antigos sem tratá-los como comprovação dos novos requisitos.
ALTER TABLE public.driver_documents
  DROP CONSTRAINT driver_documents_document_type_check,
  ADD CONSTRAINT driver_documents_document_type_check CHECK (document_type IN
    ('driver_photo','cnh_ear','vehicle_registration','background_certificate','background_state',
     'background_federal','inss_contribution','residence_proof','passenger_accident_insurance',
     'municipal_driver_registration','other'));

-- Todos os RPCs administrativos existentes e a leitura administrativa do bucket
-- passam a exigir MFA real, inclusive quando são chamados diretamente via Data API.
CREATE OR REPLACE FUNCTION public.nave_is_admin()
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path=''
AS $$
  SELECT coalesce((SELECT auth.jwt()->>'aal')='aal2',false)
    AND coalesce((SELECT auth.jwt()->'amr') @> '[{"method":"password"},{"method":"totp"}]'::jsonb,false)
    AND EXISTS(SELECT 1 FROM public.app_administrators WHERE user_id=(SELECT auth.uid()))
    AND EXISTS(SELECT 1 FROM auth.sessions
      WHERE id::text=(SELECT auth.jwt()->>'session_id') AND user_id=(SELECT auth.uid())
        AND (not_after IS NULL OR not_after>now()))
    AND EXISTS(SELECT 1 FROM auth.mfa_factors
      WHERE user_id=(SELECT auth.uid()) AND factor_type='totp' AND status='verified');
$$;
REVOKE ALL ON FUNCTION public.nave_is_admin() FROM PUBLIC,anon;
GRANT EXECUTE ON FUNCTION public.nave_is_admin() TO authenticated,service_role;

-- O arquivo continua no bucket privado, ligado ao proprietário. O upload já
-- verifica tipo de conteúdo e tamanho; a RPC verifica caminho e objeto.
CREATE OR REPLACE FUNCTION public.nave_submit_document(p_document_type text,p_storage_path text)
RETURNS uuid LANGUAGE plpgsql SECURITY DEFINER SET search_path=''
AS $$
DECLARE v_user uuid:=auth.uid(); v_doc uuid; v_review text;
BEGIN
  IF v_user IS NULL THEN RAISE EXCEPTION 'Faça login primeiro'; END IF;
  IF p_document_type IS NULL OR p_document_type NOT IN (
    'driver_photo','cnh_ear','vehicle_registration','background_certificate','background_state',
    'background_federal','inss_contribution','residence_proof','passenger_accident_insurance',
    'municipal_driver_registration','other')
    THEN RAISE EXCEPTION 'Tipo de documento inválido'; END IF;
  IF p_storage_path IS NULL OR length(p_storage_path)>500
    OR split_part(p_storage_path,'/',1)<>v_user::text
    OR split_part(p_storage_path,'/',2)<>p_document_type
    OR p_storage_path !~ '^[a-f0-9-]{36}/(driver_photo|cnh_ear|vehicle_registration|background_certificate|background_state|background_federal|inss_contribution|residence_proof|passenger_accident_insurance|municipal_driver_registration|other)/[A-Za-z0-9_.-]+$'
    OR (p_document_type='driver_photo' AND p_storage_path !~ '\.(jpg|png)$')
    THEN RAISE EXCEPTION 'Caminho inválido'; END IF;
  PERFORM 1 FROM public.driver_profiles WHERE user_id=v_user AND status IN ('pending','under_review','rejected') FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Seu cadastro de motorista não aceita novos documentos'; END IF;
  SELECT id INTO v_doc FROM public.driver_documents WHERE driver_id=v_user AND private_storage_path=p_storage_path LIMIT 1;
  IF FOUND THEN RETURN v_doc; END IF;
  SELECT review_status INTO v_review FROM public.driver_documents
    WHERE driver_id=v_user AND document_type=p_document_type ORDER BY uploaded_at DESC,id DESC LIMIT 1;
  IF v_review IN ('pending','approved') THEN RAISE EXCEPTION 'Documento já enviado para este item' USING errcode='23505'; END IF;
  IF NOT EXISTS(SELECT 1 FROM storage.objects WHERE bucket_id='nave-driver-documents' AND name=p_storage_path)
    THEN RAISE EXCEPTION 'Arquivo não encontrado no armazenamento privado'; END IF;
  INSERT INTO public.driver_documents(driver_id,document_type,private_storage_path)
    VALUES(v_user,p_document_type,p_storage_path) RETURNING id INTO v_doc;
  UPDATE public.driver_profiles SET status='under_review',updated_at=now() WHERE user_id=v_user AND status IN ('pending','under_review','rejected');
  RETURN v_doc;
END;
$$;
REVOKE ALL ON FUNCTION public.nave_submit_document(text,text) FROM PUBLIC,anon;
GRANT EXECUTE ON FUNCTION public.nave_submit_document(text,text) TO authenticated,service_role;

-- Somente o documento pendente mais recente de cada tipo pode ser decidido.
-- Bloqueio por motorista impede disputa com novo envio e análise simultânea.
CREATE OR REPLACE FUNCTION public.nave_admin_review_document(p_document_id uuid,p_status text)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path=''
AS $$
DECLARE v_doc record; v_driver uuid; v_driver_status text;
BEGIN
  IF NOT public.nave_is_admin() THEN RAISE EXCEPTION 'Acesso restrito'; END IF;
  IF p_status IS NULL OR p_status NOT IN ('approved','rejected') THEN RAISE EXCEPTION 'Decisão inválida'; END IF;
  SELECT driver_id INTO v_driver FROM public.driver_documents WHERE id=p_document_id;
  IF v_driver IS NULL OR v_driver=auth.uid() THEN RAISE EXCEPTION 'Revisão independente necessária'; END IF;
  SELECT status INTO v_driver_status FROM public.driver_profiles WHERE user_id=v_driver FOR UPDATE;
  IF v_driver_status IS NULL OR v_driver_status NOT IN ('pending','under_review','rejected') THEN RAISE EXCEPTION 'Cadastro não está em análise'; END IF;
  SELECT * INTO v_doc FROM public.driver_documents WHERE id=p_document_id AND driver_id=v_driver FOR UPDATE;
  IF NOT FOUND OR v_doc.review_status<>'pending' THEN RAISE EXCEPTION 'Documento não está pendente'; END IF;
  IF p_document_id IS DISTINCT FROM (
    SELECT id FROM public.driver_documents WHERE driver_id=v_driver AND document_type=v_doc.document_type
      ORDER BY uploaded_at DESC,id DESC LIMIT 1
  ) THEN RAISE EXCEPTION 'Documento substituído'; END IF;
  IF p_status='approved' AND NOT EXISTS (
    SELECT 1 FROM storage.objects WHERE bucket_id='nave-driver-documents' AND name=v_doc.private_storage_path
  ) THEN RAISE EXCEPTION 'Arquivo indisponível'; END IF;
  UPDATE public.driver_documents SET review_status=p_status,reviewed_at=now(),reviewed_by=auth.uid() WHERE id=p_document_id;
END;
$$;

CREATE OR REPLACE FUNCTION public.nave_admin_review_vehicle(p_vehicle_id uuid,p_status text)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path=''
AS $$
DECLARE v_driver uuid; v_driver_status text; v_car record;
BEGIN
  IF NOT public.nave_is_admin() THEN RAISE EXCEPTION 'Acesso restrito'; END IF;
  IF p_status IS NULL OR p_status NOT IN ('approved','rejected') THEN RAISE EXCEPTION 'Decisão inválida'; END IF;
  SELECT driver_id INTO v_driver FROM public.vehicles WHERE id=p_vehicle_id;
  IF v_driver IS NULL OR v_driver=auth.uid() THEN RAISE EXCEPTION 'Revisão independente necessária'; END IF;
  SELECT status INTO v_driver_status FROM public.driver_profiles WHERE user_id=v_driver FOR UPDATE;
  IF v_driver_status IS NULL OR v_driver_status NOT IN ('pending','under_review','rejected') THEN RAISE EXCEPTION 'Cadastro não está em análise'; END IF;
  SELECT * INTO v_car FROM public.vehicles WHERE id=p_vehicle_id AND driver_id=v_driver FOR UPDATE;
  IF NOT FOUND OR v_car.status<>'pending' THEN RAISE EXCEPTION 'Veículo não está pendente'; END IF;
  IF p_status='approved' THEN
    IF v_car.powertrain<>'electric' THEN RAISE EXCEPTION 'Veículo inelegível'; END IF;
    -- CRLV e APP ainda são vinculados ao cadastro, não individualmente ao veículo.
    -- Não reutilize os mesmos documentos para aprovar dois veículos.
    IF EXISTS(SELECT 1 FROM public.vehicles WHERE driver_id=v_driver AND id<>p_vehicle_id AND status='approved')
      THEN RAISE EXCEPTION 'Outro veículo já aprovado; exige novo fluxo documental'; END IF;
    IF (SELECT count(*) FROM (
      SELECT DISTINCT ON (document_type) document_type,review_status
      FROM public.driver_documents WHERE driver_id=v_driver AND document_type IN ('vehicle_registration','passenger_accident_insurance')
      ORDER BY document_type,uploaded_at DESC,id DESC
    ) latest WHERE review_status='approved')<>2 THEN
      RAISE EXCEPTION 'CRLV e seguro APP precisam estar aprovados';
    END IF;
  END IF;
  UPDATE public.vehicles SET status=p_status,updated_at=now(),reviewed_by=auth.uid() WHERE id=p_vehicle_id;
END;
$$;

CREATE OR REPLACE FUNCTION public.nave_admin_decide_driver(p_driver_id uuid,p_status text)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path=''
AS $$
DECLARE v_status text; v_docs_ok boolean;
BEGIN
  IF NOT public.nave_is_admin() THEN RAISE EXCEPTION 'Acesso restrito'; END IF;
  IF p_driver_id=auth.uid() THEN RAISE EXCEPTION 'É necessária revisão independente'; END IF;
  IF p_status IS NULL OR p_status NOT IN ('approved','rejected') THEN RAISE EXCEPTION 'Decisão inválida'; END IF;
  SELECT status INTO v_status FROM public.driver_profiles WHERE user_id=p_driver_id FOR UPDATE;
  IF NOT FOUND OR v_status NOT IN ('pending','under_review','rejected') THEN RAISE EXCEPTION 'Cadastro não está em análise'; END IF;
  IF p_status='approved' THEN
    SELECT count(*)=9 INTO v_docs_ok FROM (
      SELECT DISTINCT ON(document_type) document_type,review_status,private_storage_path
      FROM public.driver_documents WHERE driver_id=p_driver_id AND document_type IN (
        'driver_photo','cnh_ear','vehicle_registration','background_state','background_federal',
        'inss_contribution','residence_proof','passenger_accident_insurance','municipal_driver_registration')
      ORDER BY document_type,uploaded_at DESC,id DESC
    ) latest WHERE review_status='approved'
      AND EXISTS(SELECT 1 FROM storage.objects o WHERE o.bucket_id='nave-driver-documents' AND o.name=latest.private_storage_path);
    IF NOT v_docs_ok THEN RAISE EXCEPTION 'Documentação completa e revisada é obrigatória'; END IF;
    IF (SELECT count(*) FROM public.vehicles WHERE driver_id=p_driver_id AND status='approved' AND powertrain='electric')<>1
      THEN RAISE EXCEPTION 'É necessário exatamente um veículo elétrico aprovado'; END IF;
  END IF;
  -- A aprovação documental NÃO ativa o despacho, nem certifica a plataforma.
  UPDATE public.driver_profiles SET status=p_status,
    ear_verified=(p_status='approved'),background_check_verified=(p_status='approved'),
    reviewed_at=now(),reviewed_by=auth.uid(),updated_at=now()
  WHERE user_id=p_driver_id;
END;
$$;

-- Remove caminhos de arquivos da antiga lista RPC: os downloads são sempre
-- mediados pelo servidor/autenticados e não por URL pública.
CREATE OR REPLACE FUNCTION public.nave_admin_candidates()
RETURNS TABLE(driver_id uuid,driver_code text,driver_name text,driver_status text,vehicle_id uuid,vehicle_label text,vehicle_status text,documents jsonb)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=''
AS $$
BEGIN
  IF NOT public.nave_is_admin() THEN RAISE EXCEPTION 'Acesso exclusivo da administração'; END IF;
  RETURN QUERY SELECT d.user_id,d.driver_code,p.display_name,d.status,v.id,concat_ws(' · ',v.make,v.model,v.plate),v.status,
    coalesce((
      SELECT jsonb_agg(jsonb_build_object('id',doc.id,'type',doc.document_type,'status',doc.review_status,'uploaded_at',doc.uploaded_at)
          ORDER BY doc.uploaded_at DESC)
      FROM public.driver_documents doc WHERE doc.driver_id=d.user_id
    ),'[]'::jsonb)
    FROM public.driver_profiles d JOIN public.user_profiles p ON p.user_id=d.user_id
    LEFT JOIN LATERAL (SELECT ve.id,ve.make,ve.model,ve.plate,ve.status FROM public.vehicles ve
      WHERE ve.driver_id=d.user_id ORDER BY ve.created_at DESC LIMIT 1) v ON true
    ORDER BY d.submitted_at ASC;
END;
$$;
REVOKE ALL ON FUNCTION public.nave_admin_candidates(),public.nave_admin_decide_driver(uuid,text),
 public.nave_admin_review_document(uuid,text),public.nave_admin_review_vehicle(uuid,text) FROM PUBLIC,anon;
GRANT EXECUTE ON FUNCTION public.nave_admin_candidates(),public.nave_admin_decide_driver(uuid,text),
 public.nave_admin_review_document(uuid,text),public.nave_admin_review_vehicle(uuid,text) TO authenticated,service_role;

-- O gatilho original usava CASE com campos que só existem em uma tabela;
-- cada ramo PL/pgSQL deve acessar exclusivamente os campos de sua tabela.
CREATE OR REPLACE FUNCTION public.nave_track_review()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=''
AS $$
DECLARE v_driver uuid;v_old text;v_new text;v_id text;v_kind text;
BEGIN
  IF TG_TABLE_NAME='driver_documents' THEN
    v_old:=OLD.review_status;v_new:=NEW.review_status;
    v_driver:=NEW.driver_id;v_id:=NEW.id::text;v_kind:='document';
  ELSIF TG_TABLE_NAME='driver_profiles' THEN
    v_old:=OLD.status;v_new:=NEW.status;
    v_driver:=NEW.user_id;v_id:=NEW.user_id::text;v_kind:='driver';
  ELSIF TG_TABLE_NAME='vehicles' THEN
    v_old:=OLD.status;v_new:=NEW.status;
    v_driver:=NEW.driver_id;v_id:=NEW.id::text;v_kind:='vehicle';
  ELSE
    RAISE EXCEPTION 'Tabela de auditoria inesperada';
  END IF;
  IF v_old IS DISTINCT FROM v_new THEN
    INSERT INTO public.nave_review_audit(actor_id,driver_id,record_kind,record_id,old_status,new_status)
      VALUES(auth.uid(),v_driver,v_kind,v_id,v_old,v_new);
  END IF;
  RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION public.nave_track_review() FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.nave_track_review() TO service_role;

COMMIT;
