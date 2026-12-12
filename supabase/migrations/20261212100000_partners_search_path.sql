-- Pin search_path for every function in the private "partners" schema (Supabase security
-- advisor 0011 "function_search_path_mutable"). All objects in these functions are
-- schema-qualified (partners.*); built-ins come from pg_catalog, which is always searched.
-- Safe to run again.
do $$
declare f regprocedure;
begin
  for f in
    select p.oid::regprocedure
    from pg_proc p join pg_namespace n on n.oid = p.pronamespace
    where n.nspname = 'partners' and p.prokind = 'f'
  loop
    execute format('alter function %s set search_path = %L', f, '');
  end loop;
end $$;
