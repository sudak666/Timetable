-- Вікторина: правильно розвʼязані питання більше не повторюються, і питання — за класом дитини (11.12.2026).
--
-- • school_quiz_solved — назавжди: на які питання людина відповіла правильно З ПЕРШОГО РАЗУ за день.
--   Раунд такі питання пропускає. Питання з помилкою повертаються (щоб вивчити), а коли нерозвʼязані
--   скінчаться — раунд дає найдавніші розвʼязані (вже без грошей), тож вікторина ніколи не порожня.
--   Наповнюємо з гаманця (записи «🧠 Вікторина: <питання>») і сьогоднішніх відповідей.
-- • school_quiz.min_class / max_class — для яких класів питання; school_members.school_class — клас дитини.
--   Клас ставлять лише батьки (school_set_class): дитина сама собі клас не знизить.
--   Без класу (батьки, діти без класу) — усі питання. Питання не свого класу йдуть після своїх.
-- • Ще 110 питань (111–220) — програма 6 класу НУШ.
-- Старі версії застосунку й сайту працюють як раніше: формат функцій той самий (у відповіді є нове поле repeat).

-- ───────── класи ─────────
alter table public.school_quiz add column if not exists min_class smallint not null default 5;
alter table public.school_quiz add column if not exists max_class smallint not null default 11;
alter table public.school_quiz drop constraint if exists school_quiz_class_check;
alter table public.school_quiz add constraint school_quiz_class_check
  check (min_class between 1 and 11 and max_class between 1 and 11 and min_class <= max_class);

alter table public.school_members add column if not exists school_class smallint;
alter table public.school_members drop constraint if exists school_members_school_class_check;
alter table public.school_members add constraint school_members_school_class_check
  check (school_class is null or (school_class between 1 and 11 and role = 'child'));
-- Читати можна (як і решту стовпців); змінювати — лише через school_set_class.

-- Текст питання — ключ для записів гаманця («🧠 Вікторина: …»), тож однакових питань не буває.
create unique index if not exists school_quiz_q_key on public.school_quiz (q);

-- ───────── розвʼязані питання ─────────
create table if not exists public.school_quiz_solved (
  user_id uuid not null references auth.users(id) on delete cascade,
  quiz_id smallint not null references public.school_quiz(id) on delete cascade,
  solved_at timestamptz not null default now(),
  primary key (user_id, quiz_id)
);
create index if not exists school_quiz_solved_quiz_id_idx on public.school_quiz_solved (quiz_id);
alter table public.school_quiz_solved enable row level security;
revoke all on public.school_quiz_solved from anon, authenticated;

-- Що вже розвʼязано: оплачені відповіді з гаманця (текст питання — у примітці) і сьогоднішні правильні.
insert into public.school_quiz_solved (user_id, quiz_id, solved_at)
  select l.child_id, z.id, min(l.created_at)
  from public.school_ledger l
  join public.school_quiz z on l.note = left('🧠 Вікторина: ' || z.q, 200)
  where l.src = 'quiz'
  group by l.child_id, z.id
on conflict do nothing;
insert into public.school_quiz_solved (user_id, quiz_id, solved_at)
  select s.user_id, s.quiz_id, s.created_at from public.school_quiz_answers s where s.correct
on conflict do nothing;

-- ───────── клас дитини — ставлять батьки її сімʼї ─────────
create or replace function public.school_set_class(p_child uuid, p_class smallint)
returns void
language plpgsql
security definer
set search_path to ''
as $function$
declare
  v_uid uuid := auth.uid();
begin
  if v_uid is null then
    raise exception 'not authenticated' using errcode = '28000';
  end if;
  if p_class is not null and p_class not between 1 and 11 then
    raise exception 'class must be 1..11' using errcode = '22023';
  end if;
  update public.school_members c set school_class = p_class
    where c.user_id = p_child and c.role = 'child'
      and exists (select 1 from public.school_members p
                  where p.family_id = c.family_id and p.user_id = v_uid and p.role = 'parent');
  if not found then
    raise exception 'forbidden' using errcode = '42501';
  end if;
end
$function$;

-- ───────── раунд: спершу нерозвʼязані свого класу, далі інших класів, наприкінці — давно розвʼязані ─────────
create or replace function public.school_quiz_round(n integer default 3)
returns table (id smallint, q text, options text[])
language plpgsql
security definer
set search_path to ''
as $function$
declare
  v_uid uuid := auth.uid();
  v_day date := (now() at time zone 'Europe/Kyiv')::date;
  v_class smallint;
begin
  if v_uid is null then
    raise exception 'not authenticated' using errcode = '28000';
  end if;
  select m.school_class into v_class from public.school_members m
    where m.user_id = v_uid and m.role = 'child' and m.school_class is not null
    order by m.family_id limit 1;
  return query
    select z.id, z.q, array(select a from unnest(z.answers) as a order by random())
    from public.school_quiz z
    left join public.school_quiz_solved s on s.user_id = v_uid and s.quiz_id = z.id
    order by (s.quiz_id is not null),
             (v_class is not null and v_class not between z.min_class and z.max_class),
             (exists (select 1 from public.school_quiz_answers t
                      where t.user_id = v_uid and t.day = v_day and t.quiz_id = z.id)),
             s.solved_at nulls first,
             random()
    limit least(greatest(coalesce(n, 3), 1), 10);
end
$function$;

-- ───────── відповідь: як і раніше, плюс «розвʼязане» не оплачується вдруге ─────────
create or replace function public.school_quiz_answer(p_id smallint, p_answer text)
returns jsonb
language plpgsql
security definer
set search_path to ''
as $function$
declare
  v_uid uuid := auth.uid();
  v_day date := (now() at time zone 'Europe/Kyiv')::date;
  v_q public.school_quiz;
  v_ok boolean;
  v_first boolean;
  v_repeat boolean;
  v_fam uuid;
  v_raw text;
  v_price integer := 0;
  v_count integer := 0;
  v_paid integer := 0;
  c_per_day constant integer := 3;
begin
  if v_uid is null then
    raise exception 'not authenticated' using errcode = '28000';
  end if;
  select * into v_q from public.school_quiz where id = p_id;
  if not found then
    raise exception 'unknown question' using errcode = '22023';
  end if;
  v_ok := coalesce(p_answer = v_q.answers[1], false);

  -- Два одночасні запити однієї людини не повинні обійти денний ліміт (і перевірку «перша відповідь»).
  perform pg_advisory_xact_lock(hashtextextended('school_quiz:' || v_uid::text, 0));

  -- Потрібні лише сьогоднішні записи (ліміт — на день); вчорашні стираємо одразу.
  delete from public.school_quiz_answers where user_id = v_uid and day < v_day;

  v_first := not exists (select 1 from public.school_quiz_answers s
                         where s.user_id = v_uid and s.day = v_day and s.quiz_id = p_id);
  v_repeat := exists (select 1 from public.school_quiz_solved s where s.user_id = v_uid and s.quiz_id = p_id);

  -- Гроші — лише дитині сімʼї (батьки грають просто так) і лише за питання, яке ще не розвʼязувала.
  select m.family_id into v_fam from public.school_members m
    where m.user_id = v_uid and m.role = 'child' order by m.family_id limit 1;

  if v_fam is not null then
    select count(*) into v_count from public.school_quiz_answers s
      where s.user_id = v_uid and s.day = v_day and s.paid > 0;
    if v_first and v_ok and not v_repeat and v_count < c_per_day then
      select f.rates ->> 'quiz_price' into v_raw from public.school_families f where f.id = v_fam;
      v_price := case when v_raw ~ '^-?[0-9]{1,6}$' then least(greatest(v_raw::integer, 0), 1000) else 20 end;
      if v_price > 0 then
        v_paid := v_price;
        v_count := v_count + 1;
      end if;
    end if;
  end if;

  if v_first then
    insert into public.school_quiz_answers (user_id, day, quiz_id, correct, paid, answer)
      values (v_uid, v_day, p_id, v_ok, v_paid, left(p_answer, 200));
    -- Розвʼязане — лише з першої спроби: після помилки (і підглянутої правильної) питання ще повернеться.
    if v_ok then
      insert into public.school_quiz_solved (user_id, quiz_id) values (v_uid, p_id) on conflict do nothing;
    end if;
  end if;
  if v_paid > 0 then
    insert into public.school_ledger (family_id, child_id, kind, amount, note, date, src)
      values (v_fam, v_uid, 'bonus', v_paid, left('🧠 Вікторина: ' || v_q.q, 200), v_day, 'quiz');
  end if;

  return jsonb_build_object(
    'correct', v_ok,
    'right', v_q.answers[1],
    'paid', v_paid,
    'first', v_first,
    'repeat', v_repeat,
    'left', case when v_fam is null then 0 else greatest(c_per_day - v_count, 0) end
  );
end
$function$;

revoke all on function public.school_set_class(uuid, smallint) from public, anon;
revoke all on function public.school_quiz_round(integer) from public, anon;
revoke all on function public.school_quiz_answer(smallint, text) from public, anon;
grant execute on function public.school_set_class(uuid, smallint) to authenticated;
grant execute on function public.school_quiz_round(integer) to authenticated;
grant execute on function public.school_quiz_answer(smallint, text) to authenticated;

-- ───────── класи старих питань (решта — 5–11) ─────────
update public.school_quiz set min_class = 7 where id in (22, 30, 64, 98, 100); -- потужність, «Захар Беркут», «Тигролови», Au, швидкість звуку
update public.school_quiz set min_class = 8 where id in (12, 29, 67);          -- корінь, кістки людини, «Енеїда»
update public.school_quiz set min_class = 9 where id = 66;                     -- «Intermezzo»

-- ───────── 110 нових питань для 6 класу (перша відповідь — правильна) ─────────
insert into public.school_quiz (id, q, answers, min_class, max_class) values
  -- математика: подільність, дроби, відсотки, пропорції, коло, раціональні числа, координати
  (111, 'Яке з чисел ділиться на 3 без остачі?', array['111', '205', '101', '410'], 6, 11),
  (112, 'Найбільший спільний дільник чисел 12 і 18?', array['6', '3', '36', '2'], 6, 11),
  (113, 'Скороти дріб 6/8', array['3/4', '3/5', '2/3', '1/2'], 6, 11),
  (114, 'Скільки буде 1/2 + 1/3?', array['5/6', '2/5', '1/6', '2/6'], 6, 11),
  (115, 'Скільки буде 2/3 · 3/4?', array['1/2', '6/7', '5/7', '8/9'], 6, 11),
  (116, 'Модуль числа −7?', array['7', '−7', '0', '1/7'], 6, 11),
  (117, 'Яке число протилежне до 4?', array['−4', '1/4', '0', '−1/4'], 6, 11),
  (118, 'Що більше: −3 чи −5?', array['−3', '−5', 'вони рівні', 'порівняти не можна'], 6, 11),
  (119, 'Скільки буде −6 · (−2)?', array['12', '−12', '−8', '8'], 6, 11),
  (120, 'Скільки буде −10 : 2?', array['−5', '5', '−20', '20'], 6, 11),
  (121, 'Число π приблизно дорівнює…', array['3,14', '2,71', '1,41', '3,41'], 6, 11),
  (122, 'За якою формулою знаходять довжину кола?', array['C = 2πr', 'C = πr²', 'C = 2r', 'C = r + π'], 6, 11),
  (123, 'Розвʼяжи пропорцію x : 4 = 3 : 6', array['x = 2', 'x = 8', 'x = 4,5', 'x = 1'], 6, 11),
  (124, 'Скільки буде 20% від 150?', array['30', '20', '15', '75'], 6, 11),
  (125, 'Ціна 200 грн знизилась на 10%. Яка нова ціна?', array['180 грн', '190 грн', '20 грн', '100 грн'], 6, 11),
  (126, 'Як називають точку (0; 0) на координатній площині?', array['початок координат', 'вершина', 'центр кола', 'одиничний відрізок'], 6, 11),
  (127, 'У якій координатній чверті точка (−2; 3)?', array['у другій', 'у першій', 'у третій', 'у четвертій'], 6, 11),
  (128, 'Скільки буде 0,2 · 0,3?', array['0,06', '0,6', '6', '0,5'], 6, 11),
  (129, 'Яке з цих чисел просте: 27, 29, 33 чи 39?', array['29', '27', '33', '39'], 6, 11),
  (130, 'Число ділиться на 5, якщо закінчується на…', array['0 або 5', 'лише 5', 'парну цифру', '1 або 5'], 6, 11),
  (131, 'Запиши 3/5 десятковим дробом', array['0,6', '0,35', '0,3', '3,5'], 6, 11),
  (132, 'Яке число обернене до 2/7?', array['7/2', '−2/7', '2/7', '7'], 6, 11),
  (133, 'Скільки буде 1 − 3/8?', array['5/8', '3/8', '2/8', '1/8'], 6, 11),
  (134, 'Масштаб карти 1 : 100 000. Скільки на місцевості в 1 см карти?', array['1 км', '10 км', '100 км', '100 м'], 6, 11),
  (135, 'Як називають прямі, що перетинаються під прямим кутом?', array['перпендикулярні', 'паралельні', 'мимобіжні', 'рівні'], 6, 11),
  (136, 'За якою формулою знаходять площу круга?', array['S = πr²', 'S = 2πr', 'S = πd', 'S = r²'], 6, 11),
  (137, 'Скільки буде −4 + (−6)?', array['−10', '10', '2', '−2'], 6, 11),
  (138, 'Найменше спільне кратне чисел 5 і 7?', array['35', '12', '1', '70'], 6, 11),
  (139, 'Яке з чисел складене?', array['21', '2', '17', '31'], 6, 11),
  (140, 'Скільки відсотків становить 15 від 60?', array['25%', '15%', '40%', '4%'], 6, 11),
  -- українська мова: відмінки, лексика, фразеологізми, будова слова, частини мови
  (141, 'Скільки відмінків в українській мові?', array['7', '6', '5', '8'], 5, 11),
  (142, 'Кличний відмінок від слова «друг»?', array['друже', 'друг', 'другу', 'друга'], 5, 11),
  (143, 'Що означає фразеологізм «бити байдики»?', array['ледарювати', 'битися', 'грати у футбол', 'рубати дрова'], 6, 11),
  (144, 'Що означає фразеологізм «пекти раків»?', array['червоніти від сорому', 'готувати обід', 'ловити раків', 'довго чекати'], 6, 11),
  (145, 'Як називають застарілі слова на позначення зниклих предметів (булава, кольчуга)?', array['історизми', 'неологізми', 'діалектизми', 'антоніми'], 6, 11),
  (146, 'Як називають нові слова в мові?', array['неологізми', 'архаїзми', 'омоніми', 'антоніми'], 6, 11),
  (147, 'Значуща частина слова після кореня, що утворює нові слова?', array['суфікс', 'префікс', 'закінчення', 'основа'], 6, 11),
  (148, 'Який префікс у слові «прибігти»?', array['при-', 'бі-', '-ти', 'приб-'], 6, 11),
  (149, 'Яке слово — прикметник?', array['веселий', 'веселість', 'веселитися', 'весело'], 5, 11),
  (150, 'Найвищий ступінь порівняння прикметника «гарний»?', array['найгарніший', 'гарніший', 'гарнесенький', 'гарнющий'], 6, 11),
  (151, 'Яке слово — числівник?', array['сім', 'сімка', 'сімейний', 'всемеро'], 6, 11),
  (152, 'Яке слово — займенник?', array['вони', 'воля', 'вогонь', 'вовк'], 6, 11),
  (153, 'Як називають слова, однакові за звучанням, але різні за значенням (коса — коса)?', array['омоніми', 'синоніми', 'антоніми', 'пароніми'], 6, 11),
  (154, 'Як правильно написати «пів» + «яблуко»?', array['пів яблука', 'півяблука', 'пів-яблука', 'півяблоко'], 6, 11),
  (155, 'Як правильно пишеться назва пахучої рослини?', array['мʼята', 'мята', 'мьята', 'м-ята'], 5, 11),
  (156, 'Як називають слова, вживані лише в певній місцевості (бараболя — картопля)?', array['діалектизми', 'неологізми', 'професіоналізми', 'історизми'], 6, 11),
  -- українська література
  (157, 'Хто написав оповідання «Олеся»?', array['Борис Грінченко', 'Марко Вовчок', 'Іван Франко', 'Панас Мирний'], 6, 11),
  (158, 'Хто автор поеми «Давня казка»?', array['Леся Українка', 'Тарас Шевченко', 'Іван Франко', 'Олена Пчілка'], 6, 11),
  (159, 'Хто написав оповідання «Малий Мирон»?', array['Іван Франко', 'Михайло Коцюбинський', 'Григір Тютюнник', 'Всеволод Нестайко'], 6, 11),
  (160, 'Справжнє імʼя Лесі Українки?', array['Лариса Косач', 'Ольга Кобилянська', 'Марія Вілінська', 'Олена Пчілка'], 6, 11),
  (161, 'Яке літературне імʼя мала мати Лесі Українки?', array['Олена Пчілка', 'Марко Вовчок', 'Ганна Барвінок', 'Дніпрова Чайка'], 6, 11),
  (162, 'Хто написав повість «Климко»?', array['Григір Тютюнник', 'Іван Багряний', 'Всеволод Нестайко', 'Борис Грінченко'], 6, 11),
  (163, 'Хто автор повісті «Кайдашева сімʼя»?', array['Іван Нечуй-Левицький', 'Панас Мирний', 'Іван Франко', 'Михайло Коцюбинський'], 6, 11),
  (164, 'Хто написав вірш «Заповіт»?', array['Тарас Шевченко', 'Іван Франко', 'Леся Українка', 'Павло Тичина'], 5, 11),
  (165, 'Хто автор поеми-казки «Лис Микита»?', array['Іван Франко', 'Леонід Глібов', 'Тарас Шевченко', 'Марко Вовчок'], 5, 11),
  (166, 'Хто автор збірки «Сад божественних пісень»?', array['Григорій Сковорода', 'Іван Котляревський', 'Леонід Глібов', 'Григорій Квітка-Основʼяненко'], 6, 11),
  -- зарубіжна література
  (167, 'Хто з героїв грецьких міфів викрав вогонь для людей?', array['Прометей', 'Геракл', 'Зевс', 'Ікар'], 6, 11),
  (168, 'Хто автор поеми «Одіссея»?', array['Гомер', 'Езоп', 'Овідій', 'Вергілій'], 6, 11),
  (169, 'Як Робінзон Крузо назвав свого друга?', array['Пʼятниця', 'Неділя', 'Понеділок', 'Субота'], 6, 11),
  (170, 'Хто написав «Маленького принца»?', array['Антуан де Сент-Екзюпері', 'Жуль Верн', 'Віктор Гюго', 'Шарль Перро'], 6, 11),
  (171, 'Хто з героїв грецьких міфів здійснив 12 подвигів?', array['Геракл', 'Персей', 'Тесей', 'Ахілл'], 6, 11),
  (172, 'Хто полетів на воскових крилах занадто близько до Сонця?', array['Ікар', 'Дедал', 'Прометей', 'Орфей'], 6, 11),
  (173, 'Хто написав книжки про Гаррі Поттера?', array['Джоан Роулінг', 'Астрід Ліндгрен', 'Льюїс Керролл', 'Роальд Дал'], 5, 11),
  (174, 'Хто автор книжки «Пеппі Довгапанчоха»?', array['Астрід Ліндгрен', 'Джоан Роулінг', 'Ганс Крістіан Андерсен', 'Сельма Лагерлеф'], 5, 11),
  -- історія: стародавній світ і давнина на землях України
  (175, 'Як називали правителів Стародавнього Єгипту?', array['фараони', 'консули', 'архонти', 'князі'], 6, 11),
  (176, 'Яке письмо створили шумери?', array['клинопис', 'ієрогліфи', 'кирилицю', 'руни'], 6, 11),
  (177, 'У якому місті виникла демократія?', array['в Афінах', 'у Спарті', 'у Римі', 'у Вавилоні'], 6, 11),
  (178, 'Як називалася головна площа давньоримського міста?', array['форум', 'агора', 'акрополь', 'амфітеатр'], 6, 11),
  (179, 'Хто був першим римським імператором?', array['Октавіан Август', 'Юлій Цезар', 'Нерон', 'Ромул'], 6, 11),
  (180, 'Яка давня культура на землях України відома розписним посудом?', array['трипільська', 'скіфська', 'черняхівська', 'зарубинецька'], 6, 11),
  (181, 'Від кого захищала Велика Китайська стіна?', array['від кочовиків', 'від повеней', 'від піщаних бур', 'від піратів'], 6, 11),
  (182, 'Який народ кочував у степах сучасної України й славився золотою пектораллю?', array['скіфи', 'трипільці', 'римляни', 'вікінги'], 6, 11),
  (183, 'Біля якої річки виникла цивілізація Стародавнього Єгипту?', array['Ніл', 'Тигр', 'Євфрат', 'Інд'], 6, 11),
  (184, 'Яке місто, за легендою, заснували брати Ромул і Рем?', array['Рим', 'Афіни', 'Карфаген', 'Трою'], 6, 11),
  (185, 'Як називалася давньогрецька місто-держава?', array['поліс', 'ном', 'провінція', 'князівство'], 6, 11),
  (186, 'Де було давньогрецьке місто Херсонес?', array['у Криму', 'на Закарпатті', 'на Поліссі', 'на Донбасі'], 6, 11),
  -- географія
  (187, 'Як називають лінії на карті, що йдуть від полюса до полюса?', array['меридіани', 'паралелі', 'ізобари', 'горизонталі'], 6, 11),
  (188, 'Через яку обсерваторію проходить нульовий меридіан?', array['Гринвіцьку', 'Київську', 'Паризьку', 'Римську'], 6, 11),
  (189, 'Найвища вершина світу?', array['Еверест', 'Кіліманджаро', 'Монблан', 'Говерла'], 5, 11),
  (190, 'Як називається центральна, найгарячіша частина Землі?', array['ядро', 'мантія', 'земна кора', 'літосфера'], 6, 11),
  (191, 'Як називається чашоподібне заглиблення на вершині вулкана?', array['кратер', 'гейзер', 'каньйон', 'дельта'], 6, 11),
  (192, 'Яким приладом вимірюють атмосферний тиск?', array['барометром', 'термометром', 'гігрометром', 'флюгером'], 6, 11),
  (193, 'Яким приладом визначають сторони горизонту?', array['компасом', 'барометром', 'термометром', 'лінійкою'], 5, 11),
  (194, 'Найнижчий шар атмосфери, де утворюються хмари?', array['тропосфера', 'стратосфера', 'мезосфера', 'термосфера'], 6, 11),
  (195, 'Найбільший острів Землі?', array['Гренландія', 'Мадагаскар', 'Велика Британія', 'Ісландія'], 6, 11),
  (196, 'Найменший материк?', array['Австралія', 'Антарктида', 'Африка', 'Південна Америка'], 5, 11),
  (197, 'Яку широту має Північний полюс?', array['90°', '180°', '45°', '0°'], 6, 11),
  -- природничі науки
  (198, 'Найменша структурна одиниця живого організму?', array['клітина', 'орган', 'тканина', 'система органів'], 6, 11),
  (199, 'Як називається зелена речовина рослин, що вловлює світло?', array['хлорофіл', 'гемоглобін', 'крохмаль', 'меланін'], 6, 11),
  (200, 'З якою силою Земля притягує до себе тіла?', array['силою тяжіння', 'силою тертя', 'силою пружності', 'Архімедовою силою'], 6, 11),
  (201, 'У якому стані речовини перебуває лід?', array['у твердому', 'у рідкому', 'у газуватому', 'у плазмі'], 5, 11),
  (202, 'Як називають перехід речовини з рідкого стану в газуватий?', array['випаровування', 'конденсація', 'плавлення', 'кристалізація'], 6, 11),
  (203, 'Природний супутник Землі?', array['Місяць', 'Фобос', 'Європа', 'Титан'], 5, 11),
  (204, 'Як називають тварин, які їдять лише рослини?', array['травоїдні', 'хижаки', 'всеїдні', 'паразити'], 5, 11),
  (205, 'Чому на Землі день змінюється ніччю?', array['Земля обертається навколо своєї осі', 'Земля обертається навколо Сонця', 'Місяць закриває Сонце', 'Сонце гасне вночі'], 5, 11),
  (206, 'За який час Земля робить повний оберт навколо Сонця?', array['приблизно за рік', 'за добу', 'за місяць', 'за тиждень'], 5, 11),
  -- англійська
  (207, 'Past Simple від «buy»?', array['bought', 'buyed', 'brought', 'buied'], 6, 11),
  (208, 'Як англійською «подорожувати»?', array['travel', 'trouble', 'treasure', 'tribute'], 6, 11),
  (209, 'She ___ to school every day.', array['goes', 'go', 'going', 'gone'], 6, 11),
  (210, 'Як англійською «важкий» (про вагу)?', array['heavy', 'healthy', 'happy', 'hungry'], 6, 11),
  (211, 'There ___ many books on the shelf.', array['are', 'is', 'am', 'be'], 6, 11),
  (212, 'Вищий ступінь від «good»?', array['better', 'gooder', 'best', 'more good'], 6, 11),
  (213, 'Як англійською «осінь»?', array['autumn', 'spring', 'winter', 'summer'], 5, 11),
  -- інформатика
  (214, 'Як називається програма для перегляду вебсторінок?', array['браузер', 'антивірус', 'текстовий редактор', 'архіватор'], 5, 11),
  (215, 'Яке розширення має файл-зображення?', array['.png', '.mp3', '.docx', '.exe'], 6, 11),
  (216, 'Як називають послідовність команд для виконавця?', array['алгоритм', 'браузер', 'файл', 'пароль'], 5, 11),
  (217, 'Що робить комбінація Ctrl + Z?', array['скасовує останню дію', 'зберігає файл', 'закриває вікно', 'вставляє текст'], 5, 11),
  -- Україна й загальні знання
  (218, 'З яких слів починається Державний гімн України?', array['«Ще не вмерла України…»', '«Реве та стогне Дніпр широкий…»', '«Ой у лузі червона калина…»', '«Червону руту не шукай вечорами…»'], 5, 11),
  (219, 'Яке місто України — друге за кількістю мешканців після Києва?', array['Харків', 'Львів', 'Одеса', 'Дніпро'], 6, 11),
  (220, 'Який із цих інструментів — український народний?', array['бандура', 'волинка', 'банджо', 'ситар'], 5, 11)
on conflict (id) do update
  set q = excluded.q, answers = excluded.answers, min_class = excluded.min_class, max_class = excluded.max_class;
