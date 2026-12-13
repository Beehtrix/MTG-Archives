-- SQL NULL is an unavailable quote. JSON false requests the established
-- application reader for a legacy value whose JavaScript coercion or key
-- order cannot be inferred from the stored JSONB.
CREATE FUNCTION inventory_number_quote(raw jsonb, currency text)
RETURNS jsonb LANGUAGE plpgsql IMMUTABLE PARALLEL SAFE AS $$
DECLARE
  value text;
BEGIN
  IF raw IS NULL OR raw = 'null'::jsonb THEN RETURN NULL; END IF;
  IF jsonb_typeof(raw) NOT IN ('number', 'string') OR currency !~ '^[A-Z]{3}$' THEN RETURN 'false'::jsonb; END IF;
  value := btrim(raw #>> '{}');
  IF value = '' THEN RETURN NULL; END IF;
  IF value !~ '^[+-]?([0-9]+([.][0-9]*)?|[.][0-9]+)([eE][+-]?[0-9]+)?$'
     OR NOT pg_input_is_valid(value, 'double precision') THEN RETURN 'false'::jsonb; END IF;
  RETURN jsonb_build_object('amount', value::double precision, 'currency', currency);
END $$;

CREATE FUNCTION inventory_provider_quote(rates jsonb)
RETURNS jsonb LANGUAGE plpgsql IMMUTABLE PARALLEL SAFE AS $$
DECLARE
  kind text;
  quotes jsonb;
  currency text;
  raw jsonb;
BEGIN
  FOREACH kind IN ARRAY ARRAY['retail', 'market', 'low'] LOOP
    quotes := rates -> kind;
    EXIT WHEN quotes IS NOT NULL AND quotes NOT IN ('null'::jsonb,'false'::jsonb,'0'::jsonb,'""'::jsonb);
  END LOOP;
  IF jsonb_typeof(quotes) = 'array' THEN RETURN 'false'::jsonb; END IF;
  IF jsonb_typeof(quotes) IS DISTINCT FROM 'object' OR quotes = '{}'::jsonb THEN RETURN NULL; END IF;
  IF quotes->'USD' IS NOT NULL AND quotes->'USD' NOT IN ('null'::jsonb,'false'::jsonb,'0'::jsonb,'""'::jsonb) THEN
    currency := 'USD';
  ELSE
    SELECT min(key) INTO currency FROM jsonb_object_keys(quotes) key HAVING count(*) = 1;
    IF currency IS NULL THEN RETURN 'false'::jsonb; END IF;
  END IF;
  raw := quotes->currency;
  IF jsonb_typeof(raw) IN ('object','array') THEN raw := raw->'amount'; END IF;
  RETURN inventory_number_quote(raw, currency);
END $$;

CREATE FUNCTION inventory_finish_quote(prices jsonb, finish text, provider text)
RETURNS jsonb LANGUAGE plpgsql IMMUTABLE PARALLEL SAFE AS $$
DECLARE
  selected jsonb;
  alternate jsonb;
  item record;
BEGIN
  IF provider <> 'scryfall' THEN
    selected := inventory_provider_quote(prices->'mtgjson'->provider->finish);
    IF selected IS NOT NULL THEN RETURN selected; END IF;
  END IF;
  selected := inventory_number_quote(prices->(CASE finish WHEN 'foil' THEN 'usd_foil' WHEN 'etched' THEN 'usd_etched' ELSE 'usd' END), 'USD');
  IF selected IS NOT NULL OR provider = 'scryfall' THEN RETURN selected; END IF;
  IF jsonb_typeof(prices->'mtgjson') = 'array' THEN RETURN 'false'::jsonb; END IF;
  IF jsonb_typeof(prices->'mtgjson') IS DISTINCT FROM 'object' THEN RETURN NULL; END IF;
  FOR item IN SELECT key, value FROM jsonb_each(prices->'mtgjson') WHERE key <> provider LOOP
    alternate := inventory_provider_quote(item.value->finish);
    IF alternate IS NOT NULL THEN
      IF selected IS NOT NULL AND selected <> alternate THEN RETURN 'false'::jsonb; END IF;
      selected := alternate;
    END IF;
  END LOOP;
  RETURN selected;
END $$;
