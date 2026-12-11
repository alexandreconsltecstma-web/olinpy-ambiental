/* Olinpy – assistente de IA (Groq ou Gemini, chave gratuita do usuário, chamada direta do navegador).
   O modelo pode usar ferramentas: consultar prazos e empresas do escritório, CNPJ (Receita), CNAE (IBGE),
   dias úteis (feriados nacionais) e criar tarefas. Tudo o que ele escreve é minuta: o técnico revisa. */
"use strict";

const OlinpyIA = (() => {
  /* Ideias trazidas do OpenJarvis (Stanford): troca automática entre provedores, memória persistente,
     modos de agente, aprendizado por avaliações (👍/👎 viram exemplos) e telemetria de uso. Tudo cifrado no navegador. */
  let CFG = { provedor: "groq", chaves: {}, auto: true };
  let MEM = [], EXE = [], USO = [];
  let carregado = false;
  const MODELOS = { groq: "openai/gpt-oss-120b", gemini: "gemini-2.5-flash" };
  const NOME_PROV = { groq: "Groq (GPT-OSS 120B)", gemini: "Gemini 2.5 Flash" };

  async function carregar() {
    CFG = Object.assign({ provedor: "groq", chaves: {}, auto: true }, await OlinpyCripto.ler("ia", {}));
    CFG.chaves = CFG.chaves || {};
    if (CFG.chave && !CFG.chaves[CFG.provedor]) CFG.chaves[CFG.provedor] = CFG.chave; // formato antigo: uma chave só
    delete CFG.chave;
    [MEM, EXE, USO] = await Promise.all([OlinpyCripto.ler("ia_memoria", []), OlinpyCripto.ler("ia_exemplos", []), OlinpyCripto.ler("ia_uso", [])]);
    carregado = true;
  }
  const config = () => ({ provedor: CFG.provedor, temChave: !!(CFG.chaves.groq || CFG.chaves.gemini), tem: { groq: !!CFG.chaves.groq, gemini: !!CFG.chaves.gemini }, auto: CFG.auto !== false });
  async function salvarConfig({ provedor, chave, chaveGroq, chaveGemini, auto }) {
    if (!carregado) await carregar();
    CFG.provedor = provedor || CFG.provedor;
    if (chave) CFG.chaves[CFG.provedor] = chave;
    if (chaveGroq) CFG.chaves.groq = chaveGroq;
    if (chaveGemini) CFG.chaves.gemini = chaveGemini;
    if (typeof auto === "boolean") CFG.auto = auto;
    await OlinpyCripto.guardar("ia", CFG);
  }

  /* ── memória do escritório ─────────────────────────────────────────── */
  const memoria = () => MEM.slice();
  async function lembrar(texto, origem = "manual") {
    texto = String(texto || "").trim().slice(0, 300);
    if (!texto) return null;
    if (MEM.some((m) => m.texto.toLowerCase() === texto.toLowerCase())) return null;
    const m = { id: uid(), texto, origem, criada: new Date().toISOString(), por: Olinpy.sessao?.nome || "" };
    MEM.unshift(m); MEM = MEM.slice(0, 80);
    await OlinpyCripto.guardar("ia_memoria", MEM);
    return m;
  }
  async function esquecer(id) { MEM = MEM.filter((m) => m.id !== id); await OlinpyCripto.guardar("ia_memoria", MEM); }

  /* ── modos de agente ───────────────────────────────────────────────── */
  const TODAS = null; // todas as ferramentas
  const MODOS = {
    geral: { nome: "Geral", dica: "Qualquer assunto do escritório", ferr: TODAS, regra: "" },
    lic: { nome: "Licenciamento", dica: "LP/LI/LO, IMA/AL, SMDUMA, estudos ambientais",
      ferr: ["consultar_empresas", "consultar_cnpj", "consultar_cnae", "obrigacoes_do_segmento", "consultar_prazos", "lembrar"],
      regra: "Modo LICENCIAMENTO: foque em enquadramento da atividade (CNAE, porte e potencial poluidor), tipo de licença, órgão competente (IMA/AL ou município), documentos e estudos exigidos (DA, RAS, ECA, PGRS) e checklist de protocolo. Sempre lembre que o checklist oficial do órgão prevalece." },
    cond: { nome: "Condicionantes", dica: "Prazos, renovações e vencimentos",
      ferr: ["consultar_prazos", "consultar_empresas", "calcular_prazo", "criar_tarefa", "lembrar"],
      regra: "Modo CONDICIONANTES: consulte os prazos do escritório antes de responder, organize por urgência (atrasado, até 30 dias, depois), lembre que a renovação de LO deve ser pedida com antecedência mínima definida na própria licença/órgão e sugira tarefas, mas só crie se pedirem." },
    docs: { nome: "Documentos", dica: "Ofícios, declarações, justificativas, e-mails",
      ferr: ["consultar_empresas", "consultar_cnpj", "lembrar"],
      regra: "Modo DOCUMENTOS: entregue o documento pronto para colar no Word, em linguagem formal, com cabeçalho, local e data, assinatura e campos [entre colchetes] para o que não souber. Use os dados da empresa das ferramentas." },
    pesq: { nome: "Pesquisa", dica: "Normas, conceitos e comparações",
      ferr: ["consultar_cnae", "obrigacoes_do_segmento", "lembrar"],
      regra: "Modo PESQUISA: explique de forma didática, separe o que é norma federal, estadual (Alagoas) e municipal, e marque com \"confirmar na norma vigente\" tudo que não tiver certeza." },
  };
  let modoAtual = "geral";

  /* ── aprendizado por avaliação (👍 vira exemplo, 👎 vira o que evitar) ─ */
  async function avaliar(conv, i, nota) {
    const m = conv.msgs[i]; if (!m || m.papel !== "ia") return;
    m.nota = m.nota === nota ? 0 : nota;
    const perg = [...conv.msgs.slice(0, i)].reverse().find((x) => x.papel === "eu")?.texto || "";
    EXE = EXE.filter((e) => !(e.conv === conv.id && e.i === i));
    if (m.nota) EXE.unshift({ conv: conv.id, i, nota: m.nota, modo: conv.modo || "geral", pergunta: perg.slice(0, 400), resposta: m.texto.slice(0, m.nota > 0 ? 1500 : 300), quando: new Date().toISOString() });
    EXE = EXE.slice(0, 120);
    await OlinpyCripto.guardar("ia_exemplos", EXE);
  }
  function blocoAprendizado(modo) {
    const bons = EXE.filter((e) => e.nota > 0 && (e.modo === modo || modo === "geral")).slice(0, 2);
    const ruins = EXE.filter((e) => e.nota < 0).slice(0, 4);
    let t = "";
    if (bons.length) t += `\nRespostas que o escritório APROVOU (siga o estilo e o nível de detalhe, sem copiar dados de outro caso):\n${bons.map((e, k) => `[${k + 1}] Pergunta: ${e.pergunta}\nResposta aprovada: ${e.resposta}`).join("\n")}`;
    if (ruins.length) t += `\nRespostas que o escritório NÃO aprovou (evite repetir o mesmo problema):\n${ruins.map((e) => `- Pergunta: ${e.pergunta.slice(0, 150)} → início da resposta reprovada: ${e.resposta.slice(0, 160)}`).join("\n")}`;
    return t;
  }

  /* ── telemetria de uso ─────────────────────────────────────────────── */
  async function registrarUso(u) { USO.push(u); USO = USO.slice(-600); await OlinpyCripto.guardar("ia_uso", USO); }
  function resumoUso() {
    const hoje = new Date().toISOString().slice(0, 10), d7 = new Date(Date.now() - 6 * 864e5).toISOString().slice(0, 10);
    const por = (lista) => { const r = {}; for (const p of ["groq", "gemini"]) { const l = lista.filter((u) => u.prov === p);
      const okk = l.filter((u) => u.ok); r[p] = { pedidos: l.length, erros: l.length - okk.length, tokens: okk.reduce((s, u) => s + (u.tin || 0) + (u.tout || 0), 0),
        tempo: okk.length ? Math.round(okk.reduce((s, u) => s + u.ms, 0) / okk.length) : 0 }; } return r; };
    const ultimoGroq = [...USO].reverse().find((u) => u.prov === "groq" && u.limite);
    const dias = []; for (let k = 6; k >= 0; k--) { const d = new Date(Date.now() - k * 864e5).toISOString().slice(0, 10); dias.push({ d, n: USO.filter((u) => u.quando.slice(0, 10) === d && u.ok).length }); }
    return { hoje: por(USO.filter((u) => u.quando.slice(0, 10) === hoje)), semana: por(USO.filter((u) => u.quando.slice(0, 10) >= d7)), dias,
      trocas: USO.filter((u) => u.quando.slice(0, 10) >= d7 && u.reserva).length, limiteGroq: ultimoGroq?.limite || null,
      aprovadas: EXE.filter((e) => e.nota > 0).length, reprovadas: EXE.filter((e) => e.nota < 0).length, memoria: MEM.length };
  }

  /* ── ferramentas ───────────────────────────────────────────────────── */
  const FERRAMENTAS = [
    { name: "consultar_prazos", description: "Lista prazos do escritório (documentos, licenças e condicionantes) que vencem nos próximos N dias ou estão atrasados.",
      parameters: { type: "object", properties: { dias: { type: "integer", description: "janela em dias a partir de hoje (padrão 30)" },
        incluir_atrasados: { type: "boolean" }, area: { type: "string", enum: ["ma", "sst", "reg", "sg"] }, empresa: { type: "string", description: "parte do nome da empresa" } } } },
    { name: "consultar_empresas", description: "Busca empresas cadastradas no escritório e mostra segmento, município, CNPJ e quantos prazos abertos têm.",
      parameters: { type: "object", properties: { busca: { type: "string" } } } },
    { name: "consultar_cnpj", description: "Consulta dados públicos de um CNPJ na Receita Federal (razão social, situação, CNAE, endereço, porte).",
      parameters: { type: "object", properties: { cnpj: { type: "string" } }, required: ["cnpj"] } },
    { name: "consultar_cnae", description: "Descrição oficial de uma subclasse CNAE no IBGE (7 dígitos).",
      parameters: { type: "object", properties: { codigo: { type: "string" } }, required: ["codigo"] } },
    { name: "calcular_prazo", description: "Soma dias corridos ou úteis a uma data, considerando feriados nacionais (BrasilAPI).",
      parameters: { type: "object", properties: { inicio: { type: "string", description: "AAAA-MM-DD" }, dias: { type: "integer" }, uteis: { type: "boolean" } }, required: ["inicio", "dias"] } },
    { name: "obrigacoes_do_segmento", description: "Obrigações periódicas que o catálogo do Olinpy sugere para um segmento de empresa, com base legal e periodicidade.",
      parameters: { type: "object", properties: { segmento: { type: "string", enum: Object.keys(SEGMENTOS) } }, required: ["segmento"] } },
    { name: "criar_tarefa", description: "Cria uma tarefa no quadro do escritório. Use só quando o usuário pedir para criar/agendar algo.",
      parameters: { type: "object", properties: { titulo: { type: "string" }, prazo: { type: "string", description: "AAAA-MM-DD" }, empresa: { type: "string" },
        area: { type: "string", enum: ["ma", "sst", "reg", "sg"] }, responsavel: { type: "string" } }, required: ["titulo"] } },
    { name: "lembrar", description: "Guarda na memória permanente do escritório um fato curto e útil para conversas futuras (ex.: 'A LO da empresa X é protocolada no IPLAM'). Use só quando o usuário pedir para lembrar/anotar ou confirmar uma informação nova e estável. Nunca guarde senhas, chaves ou dados pessoais sensíveis.",
      parameters: { type: "object", properties: { fato: { type: "string", description: "o fato, em uma frase" } }, required: ["fato"] } },
  ];
  const ROTULO = { consultar_prazos: "prazos do escritório", consultar_empresas: "empresas", consultar_cnpj: "Receita Federal", consultar_cnae: "IBGE (CNAE)",
    calcular_prazo: "calendário de feriados", obrigacoes_do_segmento: "catálogo de obrigações", criar_tarefa: "tarefa criada", lembrar: "memória guardada" };
  const ferramentasDoModo = () => { const f = MODOS[modoAtual]?.ferr; return f ? FERRAMENTAS.filter((x) => f.includes(x.name)) : FERRAMENTAS; };

  const achaEmpresa = (nome) => { const q = String(nome || "").toLowerCase(); return q ? Olinpy.empresas().find((e) => e.nome.toLowerCase().includes(q) || (e.fantasia || "").toLowerCase().includes(q)) : null; };

  async function executar(nome, a = {}) {
    try {
      if (nome === "consultar_prazos") {
        const janela = Number(a.dias ?? 30), q = String(a.empresa || "").toLowerCase();
        const ps = Olinpy.prazos().filter((p) => !p.feito && (p.d <= janela) && (a.incluir_atrasados !== false || p.d >= 0) && p.d >= -400
          && (!a.area || p.area === a.area) && (!q || p.empresa.toLowerCase().includes(q)));
        return { hoje: HOJE_ISO, total: ps.length, prazos: ps.slice(0, 45).map((p) => ({ data: p.data, dias: p.d, empresa: curto(p.empresa), o_que: p.titulo.slice(0, 120), area: p.area, origem: p.fonte })) };
      }
      if (nome === "consultar_empresas") {
        const q = String(a.busca || "").toLowerCase(), ps = Olinpy.prazos().filter((p) => !p.feito);
        return Olinpy.empresas().filter((e) => !q || `${e.nome} ${e.cnpj} ${e.municipio}`.toLowerCase().includes(q)).slice(0, 30)
          .map((e) => ({ nome: e.nome, cnpj: e.cnpj, segmento: SEGMENTOS[e.segmento]?.nome || "", municipio: e.municipio, cnae: e.cnae,
            prazos_atrasados: ps.filter((p) => p.empresaId === e.id && p.d < 0).length, prazos_30_dias: ps.filter((p) => p.empresaId === e.id && p.d >= 0 && p.d <= 30).length }));
      }
      if (nome === "consultar_cnpj") {
        const d = await Olinpy.buscarCNPJ(a.cnpj);
        return { razao_social: d.razao_social, fantasia: d.nome_fantasia, situacao: d.descricao_situacao_cadastral, abertura: d.data_inicio_atividade, porte: d.porte,
          cnae_principal: `${d.cnae_fiscal} – ${d.cnae_fiscal_descricao}`, cnaes_secundarios: (d.cnaes_secundarios || []).slice(0, 8).map((c) => `${c.codigo} – ${c.descricao}`),
          endereco: [d.logradouro, d.numero, d.bairro, d.municipio, d.uf, d.cep].filter(Boolean).join(", "), simples: d.opcao_pelo_simples, mei: d.opcao_pelo_mei };
      }
      if (nome === "consultar_cnae") {
        const r = await fetch(`https://servicodados.ibge.gov.br/api/v2/cnae/subclasses/${soDig(a.codigo).padEnd(7, "0").slice(0, 7)}`); const d = await r.json();
        return { codigo: d.id, descricao: d.descricao, classe: d.classe?.descricao, grupo: d.classe?.grupo?.descricao, divisao: d.classe?.grupo?.divisao?.descricao, observacoes: (d.observacoes || []).slice(0, 4) };
      }
      if (nome === "calcular_prazo") {
        let d = D(a.inicio), n = Number(a.dias), passos = 0;
        if (!a.uteis) { d.setDate(d.getDate() + n); return { resultado: isoD(d), tipo: "dias corridos" }; }
        const fer = new Set(); for (const ano of [d.getFullYear(), d.getFullYear() + 1]) (await Olinpy.feriados(ano)).forEach((f) => fer.add(f.date));
        while (passos < n) { d.setDate(d.getDate() + 1); const s = isoD(d); if (d.getDay() % 6 !== 0 && !fer.has(s)) passos++; }
        return { resultado: isoD(d), tipo: "dias úteis (sem feriados estaduais/municipais)" };
      }
      if (nome === "obrigacoes_do_segmento") {
        const s = SEGMENTOS[a.segmento]; if (!s) return { erro: "segmento desconhecido" };
        return { segmento: s.nome, obrigacoes: s.sug.map((id) => { const o = OBR[id]; return { nome: o.nome, area: AREAS[o.area].nome, base: o.base, periodicidade_meses: o.meses, conferir: !!o.conferir }; }) };
      }
      if (nome === "criar_tarefa") {
        if (!Olinpy.pode("editar")) return { erro: "usuário sem permissão para criar tarefas" };
        const e = achaEmpresa(a.empresa);
        const t = { id: uid(), titulo: String(a.titulo).slice(0, 160), prazo: /^\d{4}-\d{2}-\d{2}$/.test(a.prazo || "") ? a.prazo : "", empresaId: e?.id || "", area: a.area || "ma",
          responsavel: a.responsavel || Olinpy.sessao.nome, status: "afazer", criada: new Date().toISOString(), minutos: 0, origem: "ia" };
        Olinpy.dados.tarefas.push(t); Olinpy.registrar(`Tarefa criada pelo assistente: ${t.titulo}`, t.empresaId); Olinpy.salvar();
        return { ok: true, tarefa: t.titulo, prazo: t.prazo, empresa: e?.nome || "(sem empresa)" };
      }
      if (nome === "lembrar") {
        if (/senha|token|chave de api|api key/i.test(a.fato || "")) return { erro: "não guardo senhas nem chaves" };
        const m = await lembrar(a.fato, "ia");
        return m ? { ok: true, guardado: m.texto } : { ok: false, motivo: "já estava na memória ou vazio" };
      }
      return { erro: "ferramenta desconhecida" };
    } catch (e) { return { erro: e.message }; }
  }

  function sistema() {
    const C = Olinpy.dados.config, S = Olinpy.sessao;
    return `Você é a Olinpy, assistente de IA de um escritório de consultoria (${C.escritorio}, ${C.cidade}) que atende empresas de todos os tipos nas áreas de meio ambiente/licenciamento, segurança e saúde do trabalho (NRs, PGR, PCMSO, eSocial SST), regularização (alvarás, vigilância sanitária, bombeiros, certidões) e sistemas de gestão ISO. Hoje é ${HOJE_ISO}. Quem fala com você: ${S.nome} (${S.papel}).
Regras:
- Responda em português do Brasil, direto e organizado (títulos curtos, listas, tabelas quando ajudar).
- Você APOIA o técnico; não decide por ele. Em textos para órgãos ou clientes, entregue uma MINUTA com campos [entre colchetes] e lembre de revisar.
- Cite a base legal (lei, resolução, NR) só quando tiver certeza do número; se houver dúvida ou se o prazo variar por órgão/município, diga claramente "confirmar no órgão / na norma vigente". Nunca invente números de normas, artigos, prazos ou valores de taxas.
- Para dados do escritório (prazos, empresas, condicionantes) use as ferramentas; não suponha. Para CNPJ, CNAE e contagem de dias úteis, use as ferramentas.
- Só crie tarefas quando o usuário pedir.
- Em Alagoas, o órgão estadual é o IMA/AL e a SMDUMA é a secretaria de meio ambiente de Arapiraca.
- Se o usuário pedir para lembrar/anotar algo, use a ferramenta lembrar.${MODOS[modoAtual]?.regra ? `\n${MODOS[modoAtual].regra}` : ""}${MEM.length ? `\nMemória do escritório (fatos confirmados pela equipe; use quando forem relevantes):\n${MEM.slice(0, 40).map((m) => `- ${m.texto}`).join("\n")}` : ""}${blocoAprendizado(modoAtual)}`;
  }

  /* ── chamada aos provedores ────────────────────────────────────────── */
  /* Ordem: provedor escolhido primeiro; se ele falhar por limite, servidor ou rede e houver a outra chave,
     a conversa segue no outro provedor (como o roteamento local/nuvem do OpenJarvis). */
  async function chamar(historico, usouFerramentas, info = {}) {
    if (!carregado) await carregar();
    const ordem = [CFG.provedor, CFG.provedor === "groq" ? "gemini" : "groq"].filter((p) => CFG.chaves[p]);
    if (!ordem.length) throw new Error("SEM_CHAVE");
    if (CFG.auto === false) ordem.length = 1;
    let ultimo;
    for (let k = 0; k < ordem.length; k++) {
      const prov = ordem[k], t0 = performance.now(), med = { tin: 0, tout: 0, limite: null };
      try {
        const resp = prov === "gemini" ? await chamarGemini(historico, usouFerramentas, med) : await chamarGroq(historico, usouFerramentas, med);
        info.prov = prov; info.reserva = k > 0; info.motivo = ultimo?.message;
        registrarUso({ quando: new Date().toISOString(), prov, ok: true, ms: Math.round(performance.now() - t0), tin: med.tin, tout: med.tout, limite: med.limite, reserva: k > 0, modo: modoAtual }).catch(() => {});
        return resp;
      } catch (e) {
        registrarUso({ quando: new Date().toISOString(), prov, ok: false, ms: Math.round(performance.now() - t0), st: e.st || 0, modo: modoAtual }).catch(() => {});
        ultimo = e;
        const trocavel = !e.st || e.st === 429 || e.st >= 500 || e.st === 408;
        if (!trocavel) throw e;
      }
    }
    throw ultimo;
  }

  function falha(st, msg) { const e = new Error(erroProvedor(st, msg)); e.st = st; return e; }
  async function buscar(url, opc) {
    try { return await fetch(url, opc); } catch (e) { const x = new Error("Sem conexão com a IA. Confira a internet."); x.st = 0; throw x; }
  }

  async function chamarGroq(historico, usou, med = {}) {
    const msgs = [{ role: "system", content: sistema() }, ...historico.map((m) => ({ role: m.papel === "eu" ? "user" : "assistant", content: m.texto.slice(0, 6000) }))];
    const tools = ferramentasDoModo().map((f) => ({ type: "function", function: f }));
    for (let volta = 0; volta < 5; volta++) {
      const r = await buscar("https://api.groq.com/openai/v1/chat/completions", { method: "POST",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${CFG.chaves.groq}` },
        body: JSON.stringify({ model: MODELOS.groq, messages: msgs, tools, tool_choice: "auto", temperature: 0.3, max_completion_tokens: 2500 }) });
      const d = await r.json().catch(() => ({}));
      if (!r.ok) throw falha(r.status, d?.error?.message);
      med.tin += d.usage?.prompt_tokens || 0; med.tout += d.usage?.completion_tokens || 0;
      const rr = r.headers.get("x-ratelimit-remaining-requests"), rt = r.headers.get("x-ratelimit-remaining-tokens");
      if (rr || rt) med.limite = { pedidos: rr ? Number(rr) : null, pedidosMax: Number(r.headers.get("x-ratelimit-limit-requests")) || null, tokens: rt ? Number(rt) : null, quando: new Date().toISOString() };
      const m = d.choices[0].message;
      if (!m.tool_calls?.length) return m.content || "";
      msgs.push({ role: "assistant", content: m.content || null, tool_calls: m.tool_calls });
      for (const tc of m.tool_calls) {
        let args = {}; try { args = JSON.parse(tc.function.arguments || "{}"); } catch (e) { /* vazio */ }
        usou.push(ROTULO[tc.function.name] || tc.function.name);
        const res = await executar(tc.function.name, args);
        msgs.push({ role: "tool", tool_call_id: tc.id, content: JSON.stringify(res).slice(0, 7000) });
      }
    }
    return "Não consegui concluir a consulta. Tente reformular a pergunta.";
  }

  async function chamarGemini(historico, usou, med = {}) {
    const contents = historico.map((m) => ({ role: m.papel === "eu" ? "user" : "model", parts: [{ text: m.texto.slice(0, 8000) }] }));
    for (let volta = 0; volta < 5; volta++) {
      const r = await buscar(`https://generativelanguage.googleapis.com/v1beta/models/${MODELOS.gemini}:generateContent`, { method: "POST",
        headers: { "Content-Type": "application/json", "x-goog-api-key": CFG.chaves.gemini },
        body: JSON.stringify({ systemInstruction: { parts: [{ text: sistema() }] }, contents, tools: [{ functionDeclarations: ferramentasDoModo() }], generationConfig: { temperature: 0.3 } }) });
      const d = await r.json().catch(() => ({}));
      if (!r.ok) throw falha(r.status, d?.error?.message);
      med.tin += d.usageMetadata?.promptTokenCount || 0; med.tout += d.usageMetadata?.candidatesTokenCount || 0;
      const parts = d.candidates?.[0]?.content?.parts || [];
      const chamadas = parts.filter((p) => p.functionCall);
      if (!chamadas.length) return parts.map((p) => p.text || "").join("");
      contents.push({ role: "model", parts });
      const respostas = [];
      for (const p of chamadas) { usou.push(ROTULO[p.functionCall.name] || p.functionCall.name);
        respostas.push({ functionResponse: { name: p.functionCall.name, response: { resultado: await executar(p.functionCall.name, p.functionCall.args || {}) } } }); }
      contents.push({ role: "user", parts: respostas });
    }
    return "Não consegui concluir a consulta. Tente reformular a pergunta.";
  }
  function erroProvedor(st, msg) {
    if (st === 401 || st === 403) return "A chave da IA foi recusada. Confira em Configurações.";
    if (st === 429) return "Limite gratuito da IA atingido por agora. Espere um minuto e tente de novo (ou troque de provedor em Configurações).";
    return `A IA não respondeu (${st}${msg ? `: ${msg.slice(0, 140)}` : ""}).`;
  }

  /* ── markdown simples → HTML seguro ────────────────────────────────── */
  function md(t) {
    const linhas = h(t).split("\n"), out = [];
    let lista = null, tabela = null, codigo = null;
    const inline = (s) => s.replace(/\*\*(.+?)\*\*/g, "<b>$1</b>").replace(/(^|[^*])\*([^*\n]+)\*/g, "$1<i>$2</i>").replace(/`([^`]+)`/g, "<code>$1</code>")
      .replace(/\[([^\]]+)\]\((https?:\/\/[^\s)]+)\)/g, '<a href="$2" target="_blank" rel="noopener">$1</a>');
    const fechar = () => { if (lista) { out.push(`</${lista}>`); lista = null; } if (tabela) { out.push(tabela + "</tbody></table>"); tabela = null; } };
    for (const l of linhas) {
      if (codigo !== null) { if (/^```/.test(l)) { out.push(`<pre>${codigo}</pre>`); codigo = null; } else codigo += l + "\n"; continue; }
      if (/^```/.test(l)) { fechar(); codigo = ""; continue; }
      if (/^\s*\|.*\|\s*$/.test(l)) {
        const cels = l.trim().slice(1, -1).split("|").map((c) => inline(c.trim()));
        if (cels.every((c) => /^:?-{2,}:?$/.test(c))) continue;
        if (!tabela) { fechar(); tabela = `<table><thead><tr>${cels.map((c) => `<th>${c}</th>`).join("")}</tr></thead><tbody>`; } else tabela += `<tr>${cels.map((c) => `<td>${c}</td>`).join("")}</tr>`;
        continue;
      }
      const ul = l.match(/^\s*[-*•]\s+(.*)/), ol = l.match(/^\s*\d+[.)]\s+(.*)/), hd = l.match(/^(#{1,4})\s+(.*)/);
      if (ul || ol) { const tp = ul ? "ul" : "ol"; if (lista !== tp) { fechar(); out.push(`<${tp}>`); lista = tp; } out.push(`<li>${inline((ul || ol)[1])}</li>`); continue; }
      fechar();
      if (hd) out.push(`<h${hd[1].length < 3 ? 3 : 4}>${inline(hd[2])}</h${hd[1].length < 3 ? 3 : 4}>`);
      else if (l.trim()) out.push(`<p>${inline(l)}</p>`);
    }
    if (codigo !== null) out.push(`<pre>${codigo}</pre>`);
    fechar();
    return out.join("");
  }

  /* ── tela ──────────────────────────────────────────────────────────── */
  let conversas = [], atual = null, ocupado = false;
  async function tela(c) {
    if (!carregado) await carregar();
    conversas = await OlinpyCripto.ler("conversas", []);
    c.className = "conteudo cheio";
    c.innerHTML = `<div class="chat"><aside class="chat-hist"><div class="topo-hist"><button class="btn" id="bNovaConv" style="width:100%">${ico("mais")} Nova conversa</button></div>
        <small>Conversas recentes</small><ul id="listaConv"></ul>
        <details class="mem" id="memBox"><summary>Memória do escritório <b id="memN">${MEM.length}</b></summary>
          <form id="fMem"><input id="memIn" maxlength="300" placeholder="Ex.: A Loja 1568 protocola no IPLAM"><button class="btn claro">Guardar</button></form>
          <ul id="memLista"></ul><p class="mut">A IA usa esses fatos em todas as conversas. Ela também guarda quando você pede “lembre que…”.</p></details></aside>
      <section class="chat-main"><div class="mensagens" id="msgs"><div class="larg" id="msgsL"></div></div>
        <div class="compor"><div class="modos" id="modos">${Object.entries(MODOS).map(([k, m]) => `<button type="button" data-modo="${k}" title="${h(m.dica)}" class="${k === modoAtual ? "on" : ""}">${h(m.nome)}</button>`).join("")}</div>
          <form class="caixa" id="fChat"><textarea id="entrada" rows="1" placeholder="Pergunte algo, peça um ofício, um checklist, um resumo dos prazos…"></textarea>
          <button class="btn icone" id="bEnviar" aria-label="Enviar" title="Enviar (Enter)"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M5 12h14M13 6l6 6-6 6"/></svg></button></form>
          <div class="opcoes-chat"><span>${config().temChave ? `Modelo: ${NOME_PROV[CFG.provedor]}${CFG.auto !== false && CFG.chaves.groq && CFG.chaves.gemini ? ` · reserva automática: ${NOME_PROV[CFG.provedor === "groq" ? "gemini" : "groq"]}` : ""} · <span id="usoHoje"></span>` : `<a href="#config">Configure a chave gratuita da IA</a> para começar`}</span>
            <span style="margin-left:auto">Respostas da IA são minutas: revise antes de usar.</span></div></div></section></div>`;
    $("#bNovaConv").addEventListener("click", () => { atual = null; desenhar(); $("#entrada").focus(); });
    const ent = $("#entrada");
    ent.addEventListener("input", () => { ent.style.height = "auto"; ent.style.height = Math.min(200, ent.scrollHeight) + "px"; });
    ent.addEventListener("keydown", (e) => { if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); $("#fChat").requestSubmit(); } });
    $("#fChat").addEventListener("submit", (e) => { e.preventDefault(); enviar(ent.value); });
    $$("[data-modo]").forEach((b) => b.addEventListener("click", () => {
      modoAtual = b.dataset.modo; if (atual) atual.modo = modoAtual;
      $$("[data-modo]").forEach((x) => x.classList.toggle("on", x === b)); ent.placeholder = `Modo ${MODOS[modoAtual].nome}: ${MODOS[modoAtual].dica.toLowerCase()}…`; ent.focus();
    }));
    $("#fMem").addEventListener("submit", async (e) => { e.preventDefault(); if (await lembrar($("#memIn").value)) { $("#memIn").value = ""; desenharMem(); Olinpy.toast("Guardado na memória."); } });
    desenharMem();
    const pre = sessionStorage.getItem("olinpy_pergunta");
    if (pre) { sessionStorage.removeItem("olinpy_pergunta"); atual = null; desenhar(); enviar(pre); } else { atual = conversas[0] || null; desenhar(); }
  }

  function desenharMem() {
    if (!$("#memLista")) return;
    $("#memN").textContent = MEM.length;
    $("#memLista").innerHTML = MEM.map((m) => `<li><span>${h(m.texto)}</span><button data-esq="${m.id}" title="Esquecer" aria-label="Esquecer">×</button></li>`).join("") || `<li class="fraco">Nada guardado ainda.</li>`;
    $$("[data-esq]").forEach((b) => b.addEventListener("click", async () => { await esquecer(b.dataset.esq); desenharMem(); }));
    const u = $("#usoHoje"); if (u) { const r = resumoUso().hoje; const n = r.groq.pedidos - r.groq.erros + r.gemini.pedidos - r.gemini.erros; u.textContent = `${n} pergunta${n === 1 ? "" : "s"} hoje`; }
  }

  function desenhar() {
    if (atual?.modo && atual.modo !== modoAtual && MODOS[atual.modo]) { modoAtual = atual.modo; $$("[data-modo]").forEach((x) => x.classList.toggle("on", x.dataset.modo === modoAtual)); }
    $("#listaConv").innerHTML = conversas.map((cv) => `<li><button data-cv="${cv.id}" class="${atual?.id === cv.id ? "on" : ""}" title="${h(cv.titulo)}">${h(cv.titulo)}</button></li>`).join("") || `<li class="fraco" style="padding:8px 12px;font-size:.8rem">Nenhuma ainda.</li>`;
    $$("[data-cv]").forEach((b) => b.addEventListener("click", () => { atual = conversas.find((x) => x.id === b.dataset.cv); desenhar(); }));
    const L = $("#msgsL");
    if (!atual || !atual.msgs.length) {
      const sug = ATALHOS_IA.slice(0, 6);
      L.innerHTML = `<div class="boas-vindas"><svg viewBox="0 0 40 40" width="54" height="54" aria-hidden="true"><rect width="40" height="40" rx="10" fill="#1f4d3a"/><path d="M20 8c-6.5 4.3-9.5 9.4-9.5 14.4a9.5 9.5 0 0 0 19 0C29.5 17.4 26.5 12.3 20 8z" fill="#c49a2c"/><path d="M20 32V17.5M20 23l-4-3M20 27l4.5-3.5" stroke="#1f4d3a" stroke-width="2.2" stroke-linecap="round"/></svg>
        <h2>Como posso ajudar, ${h(Olinpy.sessao.nome.split(" ")[0])}?</h2><p>Licenciamento, segurança do trabalho, alvarás, documentos, prazos do escritório e consultas à Receita. Eu preparo; você revisa e decide.</p>
        <div class="sugestoes">${sug.map((s, i) => `<button data-sug="${i}"><b>${h(s.t)}</b><span>${h(AREAS[s.area]?.nome || "Geral")}</span></button>`).join("")}</div></div>`;
      $$("[data-sug]").forEach((b) => b.addEventListener("click", () => { const s = sug[+b.dataset.sug]; if (/\[/.test(s.p)) { $("#entrada").value = s.p; $("#entrada").focus(); $("#entrada").dispatchEvent(new Event("input")); } else enviar(s.p); }));
      return;
    }
    L.innerHTML = atual.msgs.map((m, i) => `<div class="msg ${m.papel}"><span class="quem">${m.papel === "eu" ? h(Olinpy.sessao.nome[0]) : '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="M12 4c-4 2.7-6 5.9-6 9a6 6 0 0 0 12 0c0-3.1-2-6.3-6-9z"/></svg>'}</span>
      <div class="bolha">${m.usou?.length || m.reserva ? `<div class="usou">${m.usou?.length ? `Consultou: ${[...new Set(m.usou)].map((u) => `<span>${h(u)}</span>`).join("")}` : ""}${m.reserva ? `<span class="reserva" title="${h(m.motivo || "")}">respondido pelo ${h(NOME_PROV[m.prov])} (reserva)</span>` : ""}</div>` : ""}
      <div class="texto">${m.papel === "eu" ? h(m.texto) : m.erro ? `<div class="aviso">${ico("alerta")}<div>${h(m.texto)}${m.texto.includes("chave") || m.semChave ? ` <a href="#config">Abrir Configurações</a>` : ""}</div></div>` : md(m.texto)}</div>
      ${m.papel === "ia" && !m.erro ? `<div class="ferr"><button data-nota="${i}:1" class="nota${m.nota > 0 ? " on" : ""}" title="Boa resposta: vira exemplo para as próximas" aria-label="Boa resposta">👍</button><button data-nota="${i}:-1" class="nota${m.nota < 0 ? " on" : ""}" title="Resposta ruim: a IA evita repetir" aria-label="Resposta ruim">👎</button><button data-copiar="${i}">Copiar</button><button data-word="${i}">Baixar Word</button><button data-pdf="${i}">Imprimir / PDF</button></div>` : ""}</div></div>`).join("")
      + (ocupado ? `<div class="msg ia"><span class="quem">…</span><div class="bolha"><div class="pensando"><i></i><i></i><i></i></div></div></div>` : "");
    $$("[data-nota]").forEach((b) => b.addEventListener("click", async () => {
      const [i, n] = b.dataset.nota.split(":").map(Number);
      await avaliar(atual, i, n); await OlinpyCripto.guardar("conversas", conversas); desenhar();
      Olinpy.toast(atual.msgs[i].nota > 0 ? "Obrigado! Vou usar como exemplo." : atual.msgs[i].nota < 0 ? "Anotado: vou evitar respostas assim." : "Avaliação removida.");
    }));
    $$("[data-copiar]").forEach((b) => b.addEventListener("click", () => { navigator.clipboard.writeText(atual.msgs[+b.dataset.copiar].texto); Olinpy.toast("Copiado."); }));
    $$("[data-word]").forEach((b) => b.addEventListener("click", () => exportar(atual.msgs[+b.dataset.word].texto, "word")));
    $$("[data-pdf]").forEach((b) => b.addEventListener("click", () => exportar(atual.msgs[+b.dataset.pdf].texto, "pdf")));
    const box = $("#msgs"); box.scrollTop = box.scrollHeight;
  }

  async function enviar(texto) {
    texto = String(texto || "").trim();
    if (!texto || ocupado) return;
    $("#entrada").value = ""; $("#entrada").style.height = "auto";
    if (!atual) { atual = { id: uid(), titulo: texto.slice(0, 60), criada: new Date().toISOString(), msgs: [], modo: modoAtual }; conversas.unshift(atual); }
    atual.modo = modoAtual;
    atual.msgs.push({ papel: "eu", texto });
    ocupado = true; desenhar();
    const usou = [], info = {};
    try {
      const resp = await chamar(atual.msgs.filter((m) => !m.erro).slice(-10), usou, info);
      atual.msgs.push({ papel: "ia", texto: resp || "(sem resposta)", usou, prov: info.prov, reserva: info.reserva, motivo: info.motivo });
      if (usou.includes(ROTULO.lembrar)) desenharMem();
    } catch (e) {
      atual.msgs.push({ papel: "ia", erro: true, semChave: e.message === "SEM_CHAVE", texto: e.message === "SEM_CHAVE" ? "Para conversar, cadastre a chave gratuita da IA (Groq ou Gemini) em Configurações." : e.message });
    }
    ocupado = false;
    conversas = conversas.slice(0, 40);
    await OlinpyCripto.guardar("conversas", conversas);
    if (document.getElementById("msgsL")) { desenhar(); desenharMem(); }
  }

  function documentoHTML(texto) {
    const C = Olinpy.dados.config;
    return `<!doctype html><html><head><meta charset="utf-8"><title>${h(C.escritorio)}</title><style>body{font-family:Arial,sans-serif;font-size:11pt;line-height:1.45;color:#222;margin:2cm}
      h3{font-size:13pt;color:#1f4d3a}h4{font-size:11.5pt}table{border-collapse:collapse;width:100%}td,th{border:1px solid #999;padding:4px 6px;text-align:left}th{background:#eef2ef}
      .cab{border-bottom:2px solid #1f4d3a;padding-bottom:6px;margin-bottom:18px;color:#1f4d3a;font-weight:bold}.min{color:#a33;font-size:9pt;margin-top:24px}</style></head>
      <body><div class="cab">${h(C.escritorio)} · ${h(C.cidade)}</div>${md(texto)}<p class="min">Minuta gerada com apoio do assistente Olinpy em ${fd(HOJE_ISO)} – revisar e validar antes de usar.</p></body></html>`;
  }
  function exportar(texto, tipo) {
    const html = documentoHTML(texto);
    if (tipo === "word") {
      const C = Olinpy.dados.config, aviso = `\n\nMinuta gerada com apoio do assistente Olinpy em ${fd(HOJE_ISO)} – revisar e validar antes de usar.`;
      const doc = () => Olinpy.baixar(`minuta-${HOJE_ISO}.doc`, "\ufeff" + html, "application/msword");
      if (typeof gerarDocx === "function") gerarDocx(texto + aviso, [C.escritorio, C.cidade].filter(Boolean).join(" · ")).then((b) => Olinpy.baixar(`minuta-${HOJE_ISO}.docx`, b)).catch(doc);
      else doc();
      return;
    }
    const w = window.open("", "_blank"); if (!w) { Olinpy.toast("Permita pop-ups para imprimir."); return; }
    w.document.write(html); w.document.close(); w.focus(); setTimeout(() => w.print(), 400);
  }

  return { carregar, config, salvarConfig, tela, md, documentoHTML, exportar, memoria, lembrar, esquecer, resumoUso, MODOS, NOME_PROV };
})();
