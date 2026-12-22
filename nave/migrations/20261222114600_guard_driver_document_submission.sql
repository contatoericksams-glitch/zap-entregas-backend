begin;
set local lock_timeout = '3s';
create or replace function public.nave_submit_document(p_document_type text,p_storage_path text)
returns uuid language plpgsql security definer set search_path='' as $$
declare v_user uuid := auth.uid(); v_doc uuid; v_review text;
begin
  if v_user is null then raise exception 'Faça login primeiro'; end if;
  if p_document_type is null or p_document_type not in ('cnh_ear','vehicle_registration','background_certificate','other')
    then raise exception 'Tipo de documento inválido'; end if;
  if p_storage_path is null or length(p_storage_path)>500
    or split_part(p_storage_path,'/',1)<>v_user::text
    or split_part(p_storage_path,'/',2)<>p_document_type
    or p_storage_path !~ '^[a-f0-9-]{36}/(cnh_ear|vehicle_registration|background_certificate|other)/[A-Za-z0-9_.-]+$'
    then raise exception 'Caminho do documento inválido'; end if;
  perform 1 from public.driver_profiles where user_id=v_user and status in ('pending','under_review','rejected') for update;
  if not found then raise exception 'Seu cadastro de motorista não aceita novos documentos'; end if;
  select id into v_doc from public.driver_documents where driver_id=v_user and private_storage_path=p_storage_path limit 1;
  if found then return v_doc; end if;
  select review_status into v_review from public.driver_documents
     where driver_id=v_user and document_type=p_document_type order by uploaded_at desc,id desc limit 1;
  if v_review in ('pending','approved') then raise exception 'Documento já enviado para este item' using errcode='23505'; end if;
  if not exists(select 1 from storage.objects where bucket_id='nave-driver-documents' and name=p_storage_path)
    then raise exception 'Arquivo não encontrado no armazenamento privado'; end if;
  insert into public.driver_documents(driver_id,document_type,private_storage_path)
    values(v_user,p_document_type,p_storage_path) returning id into v_doc;
  update public.driver_profiles set status='under_review',updated_at=now()
    where user_id=v_user and status in ('pending','under_review','rejected');
  return v_doc;
end;
$$;
revoke all on function public.nave_submit_document(text,text) from public,anon;
grant execute on function public.nave_submit_document(text,text) to authenticated;
commit;
