-- Checks for migration 022_daily_looks.sql.
-- Safe on production: everything runs inside one transaction that is rolled back.
-- Run as a privileged role (postgres / service role). Any failed check raises an exception.

begin;

-- Test dates far in the future so they never collide with real looks.
-- Stats rows for today/J+5 are cleared inside this transaction only (rolled back).
delete from public.daily_look_stats
 where look_date in (current_date, current_date + 5);

insert into public.daily_looks (look_date, status, title, image_path)
values
  (current_date + 3650, 'published', '{"fr":"t"}'::jsonb, 'test/published.jpg'),
  (current_date + 3651, 'draft',     '{"fr":"t"}'::jsonb, 'test/draft.jpg');

set local role anon;

-- anon sees the published look and not the draft.
do $$
declare n integer;
begin
  select count(*) into n from public.daily_looks
   where look_date in (current_date + 3650, current_date + 3651);
  assert n = 1, format('anon should see exactly 1 test look, saw %s', n);
  select count(*) into n from public.daily_looks
   where look_date = current_date + 3651;
  assert n = 0, 'anon must not see the draft';
end $$;

-- anon cannot insert.
do $$
declare failed boolean := false;
begin
  begin
    insert into public.daily_looks (look_date, status, title, image_path)
    values (current_date + 3652, 'published', '{}'::jsonb, 'x.jpg');
  exception when insufficient_privilege then
    failed := true;
  end;
  assert failed, 'anon insert into daily_looks must fail';
end $$;

-- A bogus kind raises.
do $$
declare failed boolean := false;
begin
  begin
    perform public.log_daily_look_event(current_date, 'bogus');
  exception when others then
    failed := true;
  end;
  assert failed, 'log_daily_look_event with a bogus kind must raise';
end $$;

-- Two views today, one date out of window (J+5).
select public.log_daily_look_event(current_date, 'view');
select public.log_daily_look_event(current_date, 'view');
select public.log_daily_look_event(current_date + 5, 'view');

-- anon cannot read the stats (RLS without policy: 0 rows, or a privilege error).
do $$
declare n integer;
begin
  begin
    select count(*) into n from public.daily_look_stats;
  exception when insufficient_privilege then
    n := 0;
  end;
  assert n = 0, format('anon must see 0 rows of daily_look_stats, saw %s', n);
end $$;

reset role;

-- A second published look for the same date raises unique_violation.
do $$
declare failed boolean := false;
begin
  begin
    insert into public.daily_looks (look_date, status, title, image_path)
    values (current_date + 3650, 'published', '{"fr":"t2"}'::jsonb, 'test/published2.jpg');
  exception when unique_violation then
    failed := true;
  end;
  assert failed, 'a second published look for the same date must raise unique_violation';
end $$;

-- Counters: views = 2 today, nothing created for J+5.
do $$
declare v bigint; n integer;
begin
  select views into v from public.daily_look_stats where look_date = current_date;
  assert v = 2, format('views should be 2, got %s', v);
  select count(*) into n from public.daily_look_stats where look_date = current_date + 5;
  assert n = 0, 'a date at J+5 must not create a stats row';
end $$;

-- Buckets exist with the expected visibility.
do $$
declare pub boolean;
begin
  select public into pub from storage.buckets where id = 'daily-looks';
  assert pub is true, 'bucket daily-looks must exist and be public';
  select public into pub from storage.buckets where id = 'daily-looks-drafts';
  assert pub is false, 'bucket daily-looks-drafts must exist and be private';
end $$;

rollback;
