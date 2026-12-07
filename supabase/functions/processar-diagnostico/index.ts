// =====================================================================
// processar-diagnostico — recepção de leads do site dannyaraujo.com.br
// ---------------------------------------------------------------------
// O site chama esta função em dois casos (ver index.html):
//   - tipo "calculadora":  anexa os números da calculadora ao lead
//     existente (mesmo WhatsApp) — a chave anônima do site só pode
//     INSERIR em leads, não atualizar; por isso a atualização passa
//     por aqui, com a service_role.
//   - tipo "agendamento":   registra a reserva como lead site_agenda.
//   - tipo "autodiagnostico": insere o lead (mesma regra da inserção
//     direta do site; mantido como caminho alternativo).
//
// O diagnóstico em si NÃO depende desta função: o site insere direto
// em public.leads (PostgREST, chave anônima). Esta função só existe
// para o que a chave anônima não pode fazer (atualizar um lead).
//
// Segredos (Edge Function -> Secrets; nunca no código):
//   SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY (padrão do Supabase).
// A service_role ignora o RLS — por isso a função só escreve em
// `leads` e só dentro do tenant DA (slug danny-araujo), nunca lê
// outros tenants e nunca devolve dados de leads na resposta.
//
// Respostas: 200 com {ok:true, acao, lead_id} ou {ok:false, motivo}.
// Erro transitório retorna 502 para o chamador poder retentar.
// =====================================================================

const TENANT_SLUG = "danny-araujo";
// UUID do tenant DA, conferido no Supabase em 07/12/2026. Usado só se a
// busca por slug falhar; o caminho normal resolve o id pelo slug.
const TENANT_ID_FALLBACK = "d46d5209-6a16-4a4b-97d2-1f3d0d60e089";

const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers":
    "authorization, apikey, content-type, x-client-info",
  "Access-Control-Allow-Methods": "POST, GET, OPTIONS",
};

const json = (body: unknown, status = 200): Response =>
  new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json", ...CORS },
  });

interface RestCfg {
  url: string;
  key: string;
}

function restCfg(): RestCfg {
  const url = Deno.env.get("SUPABASE_URL") ?? "";
  const key = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") ?? "";
  if (!url || !key) throw new Error("SUPABASE_URL / SUPABASE_SERVICE_ROLE_KEY ausentes");
  return { url: url.replace(/\/+$/, ""), key };
}

async function sbFetch(
  cfg: RestCfg,
  path: string,
  init: RequestInit = {},
): Promise<{ status: number; data: unknown }> {
  const res = await fetch(cfg.url + "/rest/v1/" + path, {
    ...init,
    headers: {
      "Content-Type": "application/json",
      apikey: cfg.key,
      Authorization: "Bearer " + cfg.key,
      ...(init.headers as Record<string, string> | undefined),
    },
  });
  const text = await res.text();
  let data: unknown = null;
  try {
    data = text ? JSON.parse(text) : null;
  } catch {
    data = text;
  }
  return { status: res.status, data };
}

function hojeISODate(): string {
  const d = new Date();
  return d.getFullYear() + "-" + String(d.getMonth() + 1).padStart(2, "0") +
    "-" + String(d.getDate()).padStart(2, "0");
}

function soDigitos(v: unknown): string {
  return String(v ?? "").replace(/\D/g, "");
}

async function getTenantId(cfg: RestCfg): Promise<string> {
  try {
    const r = await sbFetch(
      cfg,
      "tenants?select=id&slug=eq." + encodeURIComponent(TENANT_SLUG) + "&limit=1",
    );
    const rows = r.data as Array<{ id?: string }> | null;
    if (r.status === 200 && rows && rows[0]?.id) return rows[0].id;
  } catch (e) {
    console.warn("processar-diagnostico: falha ao buscar tenant por slug:", e);
  }
  return TENANT_ID_FALLBACK;
}

interface LeadRow {
  id?: string;
  dados?: Record<string, unknown>;
  historico?: Array<{ em?: string; tipo?: string; texto?: string }>;
  origem?: string;
  criado_em?: string;
}

async function buscarLeadPorWhats(
  cfg: RestCfg,
  tenantId: string,
  whatsapp: string,
  codigo?: string,
): Promise<LeadRow | null> {
  const r = await sbFetch(
    cfg,
    "leads?select=id,dados,historico,origem,criado_em" +
      "&tenant_id=eq." + tenantId +
      "&whatsapp=eq." + encodeURIComponent(whatsapp) +
      "&order=criado_em.desc&limit=5",
  );
  if (r.status !== 200) throw new Error("busca de lead falhou: HTTP " + r.status);
  const rows = (r.data as LeadRow[]) || [];
  if (!rows.length) return null;
  if (codigo) {
    const porCodigo = rows.find((l) => (l.dados as Record<string, unknown> | undefined)?.codigo === codigo);
    if (porCodigo) return porCodigo;
  }
  return rows[0];
}

async function inserirLead(cfg: RestCfg, linha: Record<string, unknown>): Promise<string | null> {
  const r = await sbFetch(cfg, "leads?select=id", {
    method: "POST",
    headers: { Prefer: "return=representation" },
    body: JSON.stringify(linha),
  });
  if (r.status !== 201 && r.status !== 200) {
    throw new Error("insert de lead falhou: HTTP " + r.status + " " + JSON.stringify(r.data));
  }
  const rows = r.data as Array<{ id?: string }> | null;
  return rows && rows[0]?.id ? rows[0].id : null;
}

Deno.serve(async (req: Request): Promise<Response> => {
  if (req.method === "OPTIONS") return new Response(null, { status: 200, headers: CORS });
  if (req.method === "GET") return json({ ok: true, funcao: "processar-diagnostico" });

  try {
    const cfg = restCfg();
    const body = await req.json().catch(() => null) as Record<string, unknown> | null;
    if (!body || typeof body !== "object") return json({ ok: false, motivo: "payload_invalido" }, 400);

    const tipo = String(body.tipo ?? "");
    const nome = String(body.nome ?? "").trim();
    const whatsapp = soDigitos(body.whatsapp);
    const empresa = (typeof body.empresa === "string" && body.empresa.trim()) || null;
    const codigo = typeof body.codigo === "string" ? body.codigo : null;
    const agora = new Date().toISOString();

    if (!nome || !whatsapp) return json({ ok: false, motivo: "nome_whatsapp_obrigatorios" }, 400);
    const tenantId = await getTenantId(cfg);

    // --- Calculadora: anexa os números ao lead existente (mesmo WhatsApp) ---
    if (tipo === "calculadora") {
      const numeros = {
        leads_mes: body.leads_mes ?? null,
        ticket_medio: body.ticket_medio ?? null,
        conversao_atual: body.conversao_atual ?? null,
        conversao_meta: body.conversao_meta ?? null,
        receita_mesa_ano: body.receita_mesa_ano ?? null,
      };
      const existente = await buscarLeadPorWhats(cfg, tenantId, whatsapp, codigo ?? undefined);
      const textoHist =
        "Calculadora do site: " + numeros.leads_mes + " interessados/mês, " +
        numeros.conversao_atual + "% de fechamento";
      if (existente?.id) {
        const dados = { ...((existente.dados as Record<string, unknown>) || {}), ...numeros };
        const historico = [...(existente.historico || []), { em: agora, tipo: "site", texto: textoHist }];
        const r = await sbFetch(cfg, "leads?id=eq." + existente.id, {
          method: "PATCH",
          body: JSON.stringify({ dados, historico }),
        });
        if (r.status !== 200 && r.status !== 204) {
          throw new Error("update de lead falhou: HTTP " + r.status);
        }
        return json({ ok: true, acao: "calculadora_anexada", lead_id: existente.id });
      }
      const id = await inserirLead(cfg, {
        tenant_id: tenantId,
        nome,
        empresa,
        whatsapp,
        consentimento: true,
        origem: "site_calculadora",
        etapa: "novo",
        proxima_acao: "Responder em até 15 min",
        proxima_data: hojeISODate(),
        whatsapp_enviado: false,
        checklist: {},
        dados: { tipo: "calculadora", ...numeros, codigo, origem_utm: body.origem_utm ?? null },
        historico: [{ em: agora, tipo: "site", texto: "Lead pelo site (calculadora): " + textoHist }],
      });
      return json({ ok: true, acao: "calculadora_criada", lead_id: id });
    }

    // --- Autodiagnóstico: insere o lead (mesma regra da inserção direta do site) ---
    if (tipo === "autodiagnostico") {
      const pontuacao = body.pontuacao ?? null;
      const nivel = typeof body.nivel_maturidade === "string"
        ? body.nivel_maturidade
        : (typeof body.nivel === "string" ? body.nivel : null);
      const id = await inserirLead(cfg, {
        tenant_id: tenantId,
        nome,
        empresa,
        whatsapp,
        consentimento: true,
        origem: "site_diagnostico",
        etapa: "novo",
        proxima_acao: "Responder em até 15 min",
        proxima_data: hojeISODate(),
        whatsapp_enviado: false,
        checklist: {},
        dados: {
          tipo: "autodiagnostico",
          pontuacao,
          nivel,
          ativos: body.criterios_ativos ?? body.ativos ?? [],
          pendentes: body.criterios_pendentes ?? body.pendentes ?? [],
          codigo,
          origem_utm: body.origem_utm ?? null,
        },
        historico: [{
          em: agora,
          tipo: "site",
          texto: "Lead pelo site (autodiagnostico): " + pontuacao + "/9 · " + (nivel ?? ""),
        }],
      });
      return json({ ok: true, acao: "diagnostico_criado", lead_id: id });
    }

    // --- Agendamento: registra a reserva como lead site_agenda ---
    if (tipo === "agendamento") {
      const id = await inserirLead(cfg, {
        tenant_id: tenantId,
        nome,
        empresa,
        whatsapp,
        consentimento: true,
        origem: "site_agenda",
        etapa: "agendado",
        proxima_acao: "Confirmar na véspera",
        proxima_data: hojeISODate(),
        whatsapp_enviado: false,
        checklist: {},
        dados: {
          tipo: "agendamento",
          slot_chave: body.slot_chave ?? null,
          horario_escolhido: body.horario_escolhido ?? null,
          desafio_principal: body.desafio_principal ?? null,
          codigo,
          origem_utm: body.origem_utm ?? null,
        },
        historico: [{
          em: agora,
          tipo: "site",
          texto: "Lead pelo site (agendamento): " + (body.horario_escolhido ?? ""),
        }],
      });
      return json({ ok: true, acao: "agendamento_criado", lead_id: id });
    }

    return json({ ok: false, motivo: "tipo_desconhecido" }, 400);
  } catch (e) {
    console.error("processar-diagnostico:", e);
    return json({ ok: false, motivo: "erro_interno" }, 502);
  }
});
