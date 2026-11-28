-- Restaurant administrators are the owner and active managers of that restaurant.
create function public.can_manage_restaurant(p_restaurant_id uuid)
returns boolean
language sql stable security definer
set search_path = ''
as $$
    select exists (
        select 1 from public.profiles p
        where p.id = p_restaurant_id and p.role = 'negocio'
          and (p.id = auth.uid() or exists (
              select 1 from public.restaurant_staff s
              where s.restaurant_id = p.id and s.user_id = auth.uid()
                and s.is_active and s.staff_role = 'manager'
          ))
    );
$$;
revoke all on function public.can_manage_restaurant(uuid) from public, anon;
grant execute on function public.can_manage_restaurant(uuid) to authenticated;

CREATE OR REPLACE FUNCTION public.has_restaurant_access(p_restaurant_id uuid, p_roles text[] DEFAULT ARRAY['waiter'::text, 'kitchen'::text, 'cashier'::text, 'manager'::text, 'driver'::text])
 RETURNS boolean
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
select public.can_manage_restaurant(p_restaurant_id)
or exists(select 1 from public.restaurant_staff s where s.restaurant_id=p_restaurant_id and s.user_id=auth.uid() and s.is_active and s.staff_role=any(p_roles)); $function$;

CREATE OR REPLACE FUNCTION public.has_restaurant_permission(p_restaurant_id uuid, p_permission text)
 RETURNS boolean
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
select public.can_manage_restaurant(p_restaurant_id)
or exists(select 1 from public.restaurant_staff s where s.restaurant_id=p_restaurant_id and s.user_id=auth.uid() and s.is_active and case p_permission
 when 'create_orders' then s.can_create_orders when 'view_kitchen' then s.can_view_kitchen
 when 'close_accounts' then s.can_close_accounts when 'manage_delivery' then s.can_manage_delivery
 when 'deliver_orders' then s.can_deliver_orders else false end); $function$;

CREATE OR REPLACE FUNCTION public.get_my_restaurant_access()
 RETURNS TABLE(restaurant_id uuid, staff_role text, business_name text, can_create_orders boolean, can_view_kitchen boolean, can_close_accounts boolean, can_manage_delivery boolean, can_deliver_orders boolean)
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
select a.restaurant_id,a.staff_role,a.business_name,a.can_create_orders,a.can_view_kitchen,a.can_close_accounts,a.can_manage_delivery,a.can_deliver_orders from (
 select p.id restaurant_id,'owner'::text staff_role,p.business_name,true can_create_orders,true can_view_kitchen,true can_close_accounts,true can_manage_delivery,false can_deliver_orders,0 priority from public.profiles p where p.id=auth.uid() and p.role='negocio'
 union all
 select s.restaurant_id,s.staff_role,p.business_name,(s.staff_role = 'manager' or s.can_create_orders), (s.staff_role = 'manager' or s.can_view_kitchen),
        (s.staff_role = 'manager' or s.can_close_accounts), (s.staff_role = 'manager' or s.can_manage_delivery),
        s.can_deliver_orders, case when s.staff_role = 'manager' then 1 else 2 end from public.restaurant_staff s join public.profiles p on p.id=s.restaurant_id where s.user_id=auth.uid() and s.is_active
) a order by a.priority, a.restaurant_id limit 1; $function$;

-- Existing RPCs without a restaurant argument follow the same restaurant as the UI.
create function sy_private.current_managed_restaurant()
returns uuid
language sql stable security definer
set search_path = ''
as $$
    select a.restaurant_id from public.get_my_restaurant_access() a
    where a.staff_role in ('owner', 'manager');
$$;
revoke all on function sy_private.current_managed_restaurant() from public, anon, authenticated;

CREATE OR REPLACE FUNCTION public.create_staff_invite(p_staff_role text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare v_restaurant_id uuid := sy_private.current_managed_restaurant(); v_code text;v_invite public.restaurant_staff_invites%rowtype;
begin
 if p_staff_role not in('waiter','kitchen','cashier','manager','driver') then raise exception 'Rol no válido';end if;
 if v_restaurant_id is null then raise exception 'Se requiere permiso para administrar el negocio';end if;
 if p_staff_role='driver' and not exists(select 1 from public.profiles where id=v_restaurant_id and delivery_enabled) then raise exception 'Activa el servicio a domicilio antes de invitar repartidores';end if;
 v_code:=upper(substr(replace(gen_random_uuid()::text,'-',''),1,8));
 insert into public.restaurant_staff_invites(restaurant_id,code,staff_role,created_by) values(v_restaurant_id,v_code,p_staff_role,auth.uid()) returning * into v_invite;
 return jsonb_build_object('code',v_invite.code,'role',v_invite.staff_role,'expires_at',v_invite.expires_at);
end; $function$;

CREATE OR REPLACE FUNCTION public.list_restaurant_staff()
 RETURNS TABLE(id bigint, user_id uuid, full_name text, email text, staff_role text, is_active boolean, can_create_orders boolean, can_view_kitchen boolean, can_close_accounts boolean, can_manage_delivery boolean, can_deliver_orders boolean, created_at timestamp with time zone)
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$ select s.id,s.user_id,p.full_name,p.email,s.staff_role,s.is_active, (s.staff_role = 'manager' or s.can_create_orders), (s.staff_role = 'manager' or s.can_view_kitchen),
       (s.staff_role = 'manager' or s.can_close_accounts), (s.staff_role = 'manager' or s.can_manage_delivery),
       s.can_deliver_orders, s.created_at from public.restaurant_staff s join public.profiles p on p.id=s.user_id where s.restaurant_id = sy_private.current_managed_restaurant() order by s.created_at desc; $function$;

CREATE OR REPLACE FUNCTION public.set_staff_active(p_staff_id bigint, p_is_active boolean)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
begin
    update public.restaurant_staff
    set is_active = p_is_active
    where id = p_staff_id and public.can_manage_restaurant(restaurant_id);
    if not found then raise exception 'Integrante no encontrado'; end if;
end;
$function$;

CREATE OR REPLACE FUNCTION public.set_staff_permissions(p_staff_id bigint, p_can_create_orders boolean, p_can_view_kitchen boolean, p_can_close_accounts boolean, p_can_manage_delivery boolean, p_can_deliver_orders boolean)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$ begin update public.restaurant_staff set can_create_orders=p_can_create_orders,can_view_kitchen=p_can_view_kitchen,can_close_accounts=p_can_close_accounts,can_manage_delivery=p_can_manage_delivery,can_deliver_orders=p_can_deliver_orders where id=p_staff_id and public.can_manage_restaurant(restaurant_id);if not found then raise exception 'Integrante no encontrado';end if;end; $function$;

CREATE OR REPLACE FUNCTION public.get_report_bounds(p_restaurant_id uuid, p_from date, p_to date)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare v_timezone text;
begin
 if not public.can_manage_restaurant(p_restaurant_id) then raise exception 'Sin permiso para ver reportes';end if;
 select timezone into v_timezone from public.profiles where id=p_restaurant_id and role='negocio';
 if not found then raise exception 'Restaurante no encontrado';end if;
 if p_from is null or p_to is null or p_from>p_to then raise exception 'Selecciona un periodo válido';end if;
 return jsonb_build_object('from',p_from::timestamp at time zone coalesce(v_timezone,'America/Mexico_City'),'to',(p_to+1)::timestamp at time zone coalesce(v_timezone,'America/Mexico_City'));
end;$function$;

CREATE OR REPLACE FUNCTION public.set_customer_credit_settings(p_restaurant_id uuid, p_customer_id uuid, p_enabled boolean, p_credit_limit numeric DEFAULT NULL::numeric)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare v_customer public.loyalty_customers%rowtype;
begin
    if not public.can_manage_restaurant(p_restaurant_id) then raise exception 'Se requiere permiso para autorizar crédito';end if;
    if p_credit_limit is not null and p_credit_limit<0 then raise exception 'El limite no puede ser negativo';end if;
    p_credit_limit:=case when p_credit_limit is null then null else round(p_credit_limit,2) end;
    update public.loyalty_customers set credit_enabled=p_enabled,
      credit_limit=case when p_enabled then p_credit_limit else credit_limit end,updated_at=now()
    where id=p_customer_id and restaurant_id=p_restaurant_id returning * into v_customer;
    if not found then raise exception 'Cliente no encontrado';end if;
    return to_jsonb(v_customer);
end; $function$;

CREATE OR REPLACE FUNCTION public.create_credit_customer_from_checkout(p_customer_id uuid, p_restaurant_id uuid, p_name text, p_phone text, p_credit_limit numeric)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare customer public.loyalty_customers%rowtype;clean_name text:=btrim(coalesce(p_name,''));clean_phone text:=regexp_replace(coalesce(p_phone,''),'[^0-9]','','g');
begin
 if not public.can_manage_restaurant(p_restaurant_id) then
  raise exception using errcode='42501',message='Se necesita autorización del propietario de este restaurante';
 end if;
 if p_customer_id is null or char_length(clean_name) not between 2 and 120 then raise exception 'Indica un nombre de 2 a 120 caracteres';end if;
 if char_length(clean_phone) not between 7 and 15 then raise exception 'Indica un teléfono válido';end if;
 if char_length(clean_phone)=10 then clean_phone:='52'||clean_phone;end if;
 if p_credit_limit is null or p_credit_limit<=0 or p_credit_limit>9999999999.99 or p_credit_limit::text in ('NaN','Infinity','-Infinity') then raise exception 'Indica un límite de crédito mayor a cero';end if;
 p_credit_limit:=round(p_credit_limit,2);
 if p_credit_limit<=0 then raise exception 'El límite mínimo es 0.01';end if;
 perform pg_advisory_xact_lock(hashtextextended(p_restaurant_id::text||':credit-customer:'||clean_phone,0));
 select * into customer from public.loyalty_customers where id=p_customer_id;
 if found then
  if customer.restaurant_id<>p_restaurant_id or customer.customer_name<>clean_name or customer.phone<>clean_phone or customer.credit_limit is distinct from p_credit_limit or not customer.credit_enabled then raise exception 'La solicitud ya se utilizó. Revisa los clientes registrados';end if;
  return to_jsonb(customer);
 end if;
 if exists(select 1 from public.loyalty_customers c where c.restaurant_id=p_restaurant_id and
  (case when char_length(regexp_replace(c.phone,'[^0-9]','','g'))=10 then '52'||regexp_replace(c.phone,'[^0-9]','','g') else regexp_replace(c.phone,'[^0-9]','','g') end)=clean_phone) then
  raise exception 'Ya hay un cliente con este teléfono. Selecciónalo en la lista de clientes';
 end if;
 insert into public.loyalty_customers(id,restaurant_id,customer_name,phone) values(p_customer_id,p_restaurant_id,clean_name,clean_phone);
 return public.set_customer_credit_settings(p_restaurant_id,p_customer_id,true,p_credit_limit);
end;$function$;

CREATE OR REPLACE FUNCTION public.cancel_order(p_order_id bigint, p_reason text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare current_user_id uuid:=auth.uid();order_record public.orders%rowtype;cashier_pending_guest boolean;
begin
 if current_user_id is null then raise exception 'Debes iniciar sesión';end if;
 select * into order_record from public.orders where id=p_order_id for update;
 if not found then raise exception 'Pedido no encontrado';end if;
 cashier_pending_guest:=order_record.order_source='online' and order_record.service_type='pickup'
  and order_record.payment_method in ('cash','transfer') and order_record.payment_before_kitchen and order_record.payment_status='pending'
  and public.has_restaurant_permission(order_record.restaurant_id,'close_accounts');
 if order_record.customer_id is distinct from current_user_id and not public.can_manage_restaurant(order_record.restaurant_id)
 and not cashier_pending_guest then raise exception 'No tienes permiso para cancelar este pedido';end if;
 if order_record.status not in ('pendiente','preparando') then raise exception 'Este pedido ya no puede cancelarse';end if;
 if (order_record.payment_method='mercado_pago' or order_record.payment_before_kitchen) and order_record.payment_status='approved' then
  raise exception 'Un pago aprobado requiere un reembolso antes de cancelar';end if;
 if current_user_id=order_record.customer_id and order_record.status<>'pendiente' then raise exception 'El cliente solo puede cancelar pedidos pendientes';end if;
 if char_length(trim(coalesce(p_reason,'')))<3 then raise exception 'Indica el motivo de cancelación';end if;
 update public.orders set status='cancelado',cancellation_reason=left(trim(p_reason),300),cancelled_by=current_user_id
 where id=p_order_id returning * into order_record;
 return to_jsonb(order_record);
end;$function$;

CREATE OR REPLACE FUNCTION public.archive_menu_product(p_product_id uuid)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
begin
 if auth.uid() is null then raise exception 'Inicia sesión';end if;
 update public.products set is_archived=true,is_available=false where id=p_product_id and public.can_manage_restaurant(restaurant_id) and parent_product_id is null;
 if not found then raise exception 'Producto no disponible';end if;
end;$function$;

CREATE OR REPLACE FUNCTION public.save_menu_product(p_product_id uuid, p_product jsonb, p_variations jsonb DEFAULT '[]'::jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare v_restaurant_id uuid := sy_private.current_managed_restaurant(); current public.products%rowtype;v jsonb;v_id uuid;v_price numeric;label text;labels text[]:='{}';ids uuid[]:='{}';base numeric;parent_name text;
begin
 if v_restaurant_id is null then raise exception 'Se requiere permiso para editar productos';end if;
 if p_product_id is null or p_product is null or jsonb_typeof(p_product)<>'object' or p_variations is null or jsonb_typeof(p_variations)<>'array' then raise exception 'Producto inválido';end if;
 if jsonb_array_length(p_variations)>50 then raise exception 'Máximo 50 variaciones por producto';end if;
 parent_name:=trim(p_product->>'name');
 if parent_name is null or char_length(parent_name) not between 1 and 120 then raise exception 'Escribe el nombre del producto';end if;
 if p_product->>'category' is null or char_length(trim(p_product->>'category')) not between 1 and 80 or not exists(select 1 from public.menu_categories where restaurant_id=v_restaurant_id and name=trim(p_product->>'category')) then raise exception 'Selecciona una categoría del menú';end if;
 if nullif(p_product->>'kitchen_station_id','') is not null and not exists(select 1 from public.kitchen_stations where id=(p_product->>'kitchen_station_id')::bigint and restaurant_id=v_restaurant_id and is_active) then raise exception 'Selecciona una estación del negocio';end if;
 select * into current from public.products where id=p_product_id for update;
 if found and (current.restaurant_id<>v_restaurant_id or current.parent_product_id is not null or current.is_archived) then raise exception 'Producto no disponible para editar';end if;
 for v in select value from jsonb_array_elements(p_variations) loop
  label:=regexp_replace(trim(v->>'name'),'\s+',' ','g');v_price:=round((v->>'price')::numeric,2);v_id:=(v->>'id')::uuid;
  if label is null or char_length(label) not between 1 and 80 or lower(label)=any(labels) or v_id is null or v_id=any(ids) or v_id=p_product_id or v_price is null or v_price::text in ('NaN','Infinity','-Infinity') or v_price<=0 or v_price>999999 then raise exception 'Cada variación requiere un nombre único y precio válido';end if;
  if exists(select 1 from public.products where id=v_id and (parent_product_id is distinct from p_product_id or restaurant_id<>v_restaurant_id)) then raise exception 'La variación pertenece a otro producto';end if;
  labels:=array_append(labels,lower(label));ids:=array_append(ids,v_id);base:=least(base,v_price);
 end loop;
 if jsonb_array_length(p_variations)=0 then base:=round((p_product->>'price')::numeric,2);end if;
 if base is null or base::text in ('NaN','Infinity','-Infinity') or base<=0 or base>999999 then raise exception 'Indica un precio válido';end if;
 insert into public.products(id,restaurant_id,name,price,category,kitchen_station_id,image_url,is_available,has_variations)
 values(p_product_id,v_restaurant_id,parent_name,base,nullif(trim(p_product->>'category'),''),nullif(p_product->>'kitchen_station_id','')::bigint,nullif(p_product->>'image_url',''),true,jsonb_array_length(p_variations)>0)
 on conflict(id) do update set name=excluded.name,price=excluded.price,category=excluded.category,kitchen_station_id=excluded.kitchen_station_id,image_url=case when p_product ? 'image_url' then excluded.image_url else public.products.image_url end,has_variations=excluded.has_variations where public.products.restaurant_id=v_restaurant_id and public.products.parent_product_id is null;
 if not found then raise exception 'Producto no disponible';end if;
 -- Retire removed options without deleting IDs needed by pending orders or kitchen.
 update public.products set is_archived=true,is_available=false where parent_product_id=p_product_id;
 for v in select value from jsonb_array_elements(p_variations) loop
  insert into public.products(id,restaurant_id,parent_product_id,variation_name,name,price,is_available,is_archived)
  values((v->>'id')::uuid,v_restaurant_id,p_product_id,v->>'name',parent_name,round((v->>'price')::numeric,2),coalesce((v->>'is_available')::boolean,true),false)
  on conflict(id) do update set variation_name=excluded.variation_name,price=excluded.price,is_available=excluded.is_available,is_archived=false where public.products.restaurant_id=v_restaurant_id and public.products.parent_product_id=p_product_id;
  if not found then raise exception 'Variación no disponible';end if;
 end loop;
 return jsonb_build_object('id',p_product_id,'variation_count',jsonb_array_length(p_variations));
end;$function$;

alter policy products_delete_owner on public.products
    using (public.can_manage_restaurant(restaurant_id));

alter policy orders_delete_restaurant on public.orders
    using ((public.can_manage_restaurant(restaurant_id) AND (status = ANY (ARRAY['entregado'::text, 'cancelado'::text]))));

alter policy staff_owner_manage on public.restaurant_staff
    using (public.can_manage_restaurant(restaurant_id))
    with check (public.can_manage_restaurant(restaurant_id));

alter policy staff_invites_owner on public.restaurant_staff_invites
    using (public.can_manage_restaurant(restaurant_id))
    with check ((public.can_manage_restaurant(restaurant_id) AND (created_by = ( SELECT auth.uid() AS uid))));

alter policy staff_read on public.restaurant_staff
    using (((user_id = ( SELECT auth.uid() AS uid)) OR public.can_manage_restaurant(restaurant_id)));

alter policy tables_management on public.restaurant_tables
    using (public.can_manage_restaurant(restaurant_id))
    with check (public.can_manage_restaurant(restaurant_id));

alter policy audit_owner_read on public.order_audit_logs
    using (public.can_manage_restaurant(restaurant_id));

alter policy stations_owner_manage on public.kitchen_stations
    using (public.can_manage_restaurant(restaurant_id))
    with check (public.can_manage_restaurant(restaurant_id));

alter policy coupons_owner on public.coupons
    using (public.can_manage_restaurant(restaurant_id))
    with check (public.can_manage_restaurant(restaurant_id));

alter policy reservations_owner on public.reservations
    using (public.can_manage_restaurant(restaurant_id))
    with check (public.can_manage_restaurant(restaurant_id));

alter policy loyalty_owner on public.loyalty_customers
    using (public.can_manage_restaurant(restaurant_id))
    with check (public.can_manage_restaurant(restaurant_id));

alter policy menu_categories_owner_read on public.menu_categories
    using (public.can_manage_restaurant(restaurant_id));

alter policy products_insert_owner on public.products
    with check (public.can_manage_restaurant(restaurant_id));

alter policy products_update_owner on public.products
    using (public.can_manage_restaurant(restaurant_id))
    with check (public.can_manage_restaurant(restaurant_id) and price > 0);

alter policy menu_categories_owner_create on public.menu_categories
    with check (public.can_manage_restaurant(restaurant_id));

alter policy ratings_read on public.ratings
    using ((customer_id = (select auth.uid())) or public.can_manage_restaurant(restaurant_id));

-- Limit shared media access to the folder of an administered business.
create function public.can_manage_restaurant_media(p_path text)
returns boolean
language sql stable security invoker
set search_path = ''
as $$
    select case
        when split_part(p_path, '/', 1) ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
        then public.can_manage_restaurant(split_part(p_path, '/', 1)::uuid)
        else false
    end;
$$;
revoke all on function public.can_manage_restaurant_media(text) from public, anon;
grant execute on function public.can_manage_restaurant_media(text) to authenticated;

create policy restaurant_administrators_insert_images on storage.objects for insert to authenticated
with check (bucket_id = 'product-images' and public.can_manage_restaurant_media(name));
create policy restaurant_administrators_update_images on storage.objects for update to authenticated
using (bucket_id = 'product-images' and public.can_manage_restaurant_media(name))
with check (bucket_id = 'product-images' and public.can_manage_restaurant_media(name));
create policy restaurant_administrators_delete_images on storage.objects for delete to authenticated
using (bucket_id = 'product-images' and public.can_manage_restaurant_media(name));

-- Expose only the columns used by business settings, including transfer instructions.
create function public.get_restaurant_settings(p_restaurant_id uuid)
returns jsonb
language sql stable security definer
set search_path = ''
as $$
    select to_jsonb(settings) from (
        select p.business_name, p.phone, p.business_hours, p.open_time,
        p.close_time, p.address, p.accepting_orders, p.latitude,
        p.longitude, p.delivery_enabled, p.delivery_radius_km, p.delivery_minimum,
        p.delivery_base_fee, p.delivery_fee_per_km, p.delivery_free_over, p.delivery_prep_minutes,
        p.pickup_prep_minutes, p.dine_in_prep_minutes, p.payment_cash, p.payment_transfer,
        p.payment_online, p.guest_pickup_enabled, p.bank_name, p.bank_account_holder,
        p.bank_clabe, p.avatar_url, p.mercado_pago_connected, p.timezone
        from public.profiles p
        where p.id = p_restaurant_id and public.can_manage_restaurant(p.id)
    ) settings;
$$;

create function public.update_restaurant_settings(p_restaurant_id uuid, p_values jsonb)
returns void
language plpgsql security definer
set search_path = ''
as $$
declare
    current_settings public.profiles%rowtype;
    updated public.profiles%rowtype;
begin
    if not public.can_manage_restaurant(p_restaurant_id) then
        raise exception 'Se requiere permiso para administrar el negocio' using errcode = '42501';
    end if;
    if jsonb_typeof(p_values) is distinct from 'object' or p_values - array[
        'business_name', 'phone', 'business_hours', 'open_time', 'close_time', 'address',
        'accepting_orders', 'latitude', 'longitude', 'delivery_enabled', 'delivery_radius_km', 'delivery_minimum',
        'delivery_base_fee', 'delivery_fee_per_km', 'delivery_free_over', 'delivery_prep_minutes', 'pickup_prep_minutes', 'dine_in_prep_minutes',
        'payment_cash', 'payment_transfer', 'payment_online', 'guest_pickup_enabled', 'bank_name', 'bank_account_holder',
        'bank_clabe', 'avatar_url'
    ] <> '{}'::jsonb then
        raise exception 'Configuración de negocio inválida' using errcode = '22023';
    end if;

    select * into strict current_settings from public.profiles where id = p_restaurant_id for update;
    updated := jsonb_populate_record(current_settings, p_values);
    update public.profiles set
        business_name = updated.business_name,
        phone = updated.phone,
        business_hours = updated.business_hours,
        open_time = updated.open_time,
        close_time = updated.close_time,
        address = updated.address,
        accepting_orders = updated.accepting_orders,
        latitude = updated.latitude,
        longitude = updated.longitude,
        delivery_enabled = updated.delivery_enabled,
        delivery_radius_km = updated.delivery_radius_km,
        delivery_minimum = updated.delivery_minimum,
        delivery_base_fee = updated.delivery_base_fee,
        delivery_fee_per_km = updated.delivery_fee_per_km,
        delivery_free_over = updated.delivery_free_over,
        delivery_prep_minutes = updated.delivery_prep_minutes,
        pickup_prep_minutes = updated.pickup_prep_minutes,
        dine_in_prep_minutes = updated.dine_in_prep_minutes,
        payment_cash = updated.payment_cash,
        payment_transfer = updated.payment_transfer,
        payment_online = updated.payment_online,
        guest_pickup_enabled = updated.guest_pickup_enabled,
        bank_name = updated.bank_name,
        bank_account_holder = updated.bank_account_holder,
        bank_clabe = updated.bank_clabe,
        avatar_url = updated.avatar_url
    where id = p_restaurant_id;
end;
$$;

revoke all on function public.get_restaurant_settings(uuid), public.update_restaurant_settings(uuid, jsonb) from public, anon;
grant execute on function public.get_restaurant_settings(uuid), public.update_restaurant_settings(uuid, jsonb) to authenticated;

-- Pending payment authorizations are attributed to the initiating business administrator.
alter table public.mercado_pago_oauth_states
    add column requested_by uuid references public.profiles(id) on delete cascade;
