# Extração de Dados Operacionais — Clínica Saúde Plena (tenant `clinica-demo`)

## 1. Introdução

Este documento contém os dados operacionais reais extraídos dos ficheiros RAG do tenant `clinica-demo`
(`configs/clinica-demo/docs/*.md`: `equipa-medica.md`, `especialidades-servicos.md`,
`informacoes-gerais.md`, `marcacoes-politicas.md`, `perguntas-frequentes.md`, `precos-seguros.md`),
estruturados segundo o schema `OperationalCatalogData` definido em
`server/src/repositories/operational-catalog.repository.ts` / `server/src/models/operational-catalog.model.ts`.

**Propósito:** referência informativa/preparatória para uma futura ingestão real do catálogo operacional
deste tenant no `OperationalCatalogModel`.

**Importante:** este documento **não afecta e não substitui** o ficheiro
`server/src/catalogs/clinica-demo.catalog.ts`, que é um **fixture de teste** partilhado por 7 suites
de teste (`uc`, `un`, `helena-duarte`, `miguel-azevedo`, `sofia-matos`, `ines-carvalho` como psicóloga).
Esse ficheiro não deve ser tocado com base neste documento.

**Regra anti-alucinação aplicada:** todos os valores abaixo foram confirmados directamente no texto dos
6 ficheiros fonte. Onde um valor (nomeadamente percentagens de cobertura de seguro) não existe de forma
exacta nos docs, está explicitamente marcado como `"não disponível nos docs"` — nunca inventado.

---

## 2. Tabela de Unidades (`units`)

| id | name | active |
|---|---|---|
| `un-lisboa-aguiar` | Clínica Saúde Plena — Av. António Augusto de Aguiar, 45, 1.º andar, 1050-017 Lisboa | true |

Fonte: `informacoes-gerais.md` — secção "Localização". Única morada física mencionada nos docs.

---

## 3. Tabela de Especialidades (`specialties`)

| id | name | active |
|---|---|---|
| `esp-medicina-geral-familiar` | Medicina Geral e Familiar | true |
| `esp-cardiologia` | Cardiologia | true |
| `esp-ortopedia-traumatologia` | Ortopedia e Traumatologia | true |
| `esp-dermatologia` | Dermatologia e Venereologia | true |
| `esp-pediatria` | Pediatria | true |
| `esp-ginecologia-obstetricia` | Ginecologia e Obstetrícia | true |
| `esp-psicologia` | Psicologia (Clínica) | true |
| `esp-nutricao` | Nutrição Clínica e Dietética | true |

Fonte: `especialidades-servicos.md` (nomes completos dos cabeçalhos `##`).

---

## 4. Tabela de Profissionais (`professionals`)

| id | name | specialtyId | unitIds | active |
|---|---|---|---|---|
| `prof-paulo-ferreira` | Dr. Paulo Ferreira | `esp-medicina-geral-familiar` | `["un-lisboa-aguiar"]` | true |
| `prof-ana-melo` | Dra. Ana Melo | `esp-cardiologia` | `["un-lisboa-aguiar"]` | true |
| `prof-joao-santos` | Dr. João Santos | `esp-ortopedia-traumatologia` | `["un-lisboa-aguiar"]` | true |
| `prof-filipa-monteiro` | Dra. Filipa Monteiro | `esp-ortopedia-traumatologia` | `["un-lisboa-aguiar"]` | true |
| `prof-mariana-costa` | Dra. Mariana Costa | `esp-dermatologia` | `["un-lisboa-aguiar"]` | true |
| `prof-rita-oliveira` | Dra. Rita Oliveira | `esp-pediatria` | `["un-lisboa-aguiar"]` | true |
| `prof-bernardo-lima` | Dr. Bernardo Lima | `esp-pediatria` | `["un-lisboa-aguiar"]` | true |
| `prof-catarina-silva` | Dra. Catarina Silva | `esp-ginecologia-obstetricia` | `["un-lisboa-aguiar"]` | true |
| `prof-tiago-rocha` | Dr. Tiago Rocha | `esp-psicologia` | `["un-lisboa-aguiar"]` | true |
| `prof-leonor-figueiredo` | Dra. Leonor Figueiredo | `esp-psicologia` | `["un-lisboa-aguiar"]` | true |
| `prof-ines-carvalho` | Dra. Inês Carvalho | `esp-nutricao` | `["un-lisboa-aguiar"]` | true |

Fonte: `equipa-medica.md`. Cada profissional tem exactamente uma especialidade documentada — compatível
com a restrição do schema (`specialtyId` singular).

---

## 5. Tabela de Serviços (`services`)

| id | name | active |
|---|---|---|
| `svc-consulta-primeira-vez` | Consulta de Primeira Vez | true |
| `svc-consulta-seguimento` | Consulta de Seguimento | true |
| `svc-sessao-casal` | Sessão de Casal (Psicologia) | true |

Fonte: `especialidades-servicos.md` e `precos-seguros.md`. A sessão de casal é explicitamente distinta
da consulta individual de Psicologia (€95 vs. €75) — modelada como serviço próprio.

---

## 6. Tabela de Offers (`offers`)

Preços confirmados na tabela oficial "Tabela de Preços — Consultas" em `precos-seguros.md`.
Todos os campos: `unitId = "un-lisboa-aguiar"`, `eligibilityRequired = false`, `returnEligibilityRole = "none"`
(não existe política de retorno gratuito — cada seguimento tem preço próprio).

| id | unitId | specialtyId | professionalId | serviceId | priceCents | eligibilityRequired | returnEligibilityRole | active |
|---|---|---|---|---|---|---|---|---|
| `offer-paulo-ferreira-primeira` | un-lisboa-aguiar | esp-medicina-geral-familiar | prof-paulo-ferreira | svc-consulta-primeira-vez | 5500 | false | none | true |
| `offer-paulo-ferreira-seguimento` | un-lisboa-aguiar | esp-medicina-geral-familiar | prof-paulo-ferreira | svc-consulta-seguimento | 4500 | false | none | true |
| `offer-ana-melo-primeira` | un-lisboa-aguiar | esp-cardiologia | prof-ana-melo | svc-consulta-primeira-vez | 9500 | false | none | true |
| `offer-ana-melo-seguimento` | un-lisboa-aguiar | esp-cardiologia | prof-ana-melo | svc-consulta-seguimento | 7500 | false | none | true |
| `offer-joao-santos-primeira` | un-lisboa-aguiar | esp-ortopedia-traumatologia | prof-joao-santos | svc-consulta-primeira-vez | 9000 | false | none | true |
| `offer-joao-santos-seguimento` | un-lisboa-aguiar | esp-ortopedia-traumatologia | prof-joao-santos | svc-consulta-seguimento | 7000 | false | none | true |
| `offer-filipa-monteiro-primeira` | un-lisboa-aguiar | esp-ortopedia-traumatologia | prof-filipa-monteiro | svc-consulta-primeira-vez | 9000 | false | none | true |
| `offer-filipa-monteiro-seguimento` | un-lisboa-aguiar | esp-ortopedia-traumatologia | prof-filipa-monteiro | svc-consulta-seguimento | 7000 | false | none | true |
| `offer-mariana-costa-primeira` | un-lisboa-aguiar | esp-dermatologia | prof-mariana-costa | svc-consulta-primeira-vez | 8500 | false | none | true |
| `offer-mariana-costa-seguimento` | un-lisboa-aguiar | esp-dermatologia | prof-mariana-costa | svc-consulta-seguimento | 6500 | false | none | true |
| `offer-rita-oliveira-primeira` | un-lisboa-aguiar | esp-pediatria | prof-rita-oliveira | svc-consulta-primeira-vez | 6500 | false | none | true |
| `offer-rita-oliveira-seguimento` | un-lisboa-aguiar | esp-pediatria | prof-rita-oliveira | svc-consulta-seguimento | 5000 | false | none | true |
| `offer-bernardo-lima-primeira` | un-lisboa-aguiar | esp-pediatria | prof-bernardo-lima | svc-consulta-primeira-vez | 6500 | false | none | true |
| `offer-bernardo-lima-seguimento` | un-lisboa-aguiar | esp-pediatria | prof-bernardo-lima | svc-consulta-seguimento | 5000 | false | none | true |
| `offer-catarina-silva-primeira` | un-lisboa-aguiar | esp-ginecologia-obstetricia | prof-catarina-silva | svc-consulta-primeira-vez | 9000 | false | none | true |
| `offer-catarina-silva-seguimento` | un-lisboa-aguiar | esp-ginecologia-obstetricia | prof-catarina-silva | svc-consulta-seguimento | 7000 | false | none | true |
| `offer-tiago-rocha-primeira` | un-lisboa-aguiar | esp-psicologia | prof-tiago-rocha | svc-consulta-primeira-vez | 7500 | false | none | true |
| `offer-tiago-rocha-seguimento` | un-lisboa-aguiar | esp-psicologia | prof-tiago-rocha | svc-consulta-seguimento | 7500 | false | none | true |
| `offer-tiago-rocha-casal` | un-lisboa-aguiar | esp-psicologia | prof-tiago-rocha | svc-sessao-casal | 9500 | false | none | true |
| `offer-leonor-figueiredo-primeira` | un-lisboa-aguiar | esp-psicologia | prof-leonor-figueiredo | svc-consulta-primeira-vez | 7500 | false | none | true |
| `offer-leonor-figueiredo-seguimento` | un-lisboa-aguiar | esp-psicologia | prof-leonor-figueiredo | svc-consulta-seguimento | 7500 | false | none | true |
| `offer-leonor-figueiredo-casal` | un-lisboa-aguiar | esp-psicologia | prof-leonor-figueiredo | svc-sessao-casal | 9500 | false | none | true |
| `offer-ines-carvalho-primeira` | un-lisboa-aguiar | esp-nutricao | prof-ines-carvalho | svc-consulta-primeira-vez | 6000 | false | none | true |
| `offer-ines-carvalho-seguimento` | un-lisboa-aguiar | esp-nutricao | prof-ines-carvalho | svc-consulta-seguimento | 4500 | false | none | true |

**Nota sobre Psicologia — sessão de casal:** os docs (`especialidades-servicos.md`) atribuem a sessão de
casal à especialidade "Psicologia Clínica" de forma genérica, sem indicar qual dos dois psicólogos
(Dr. Tiago Rocha / Dra. Leonor Figueiredo) a realiza. Assumiu-se, por omissão explícita, que **ambos**
oferecem o serviço. Isto é uma suposição e está listado na secção "O que ainda falta".

**24 offers no total** (11 profissionais × 2 consultas + 2 profissionais de Psicologia × 1 sessão de casal).

---

## 7. Serviços não modeláveis no schema actual

Os seguintes itens existem nos docs com preços reais em euros, mas **não podem ser modelados como
`offers`** porque o schema exige `professionalId` obrigatório, e estes itens não têm um profissional
individual associado de forma inequívoca nos documentos (são realizados pela equipa de enfermagem,
laboratório parceiro, ou são pacotes multi-componente).

### 7.1 Exames e Procedimentos (16 itens)

| Exame / Procedimento | Preço (€) |
|---|---|
| ECG em repouso | 25 |
| Holter cardíaco 24h | 85 |
| Holter cardíaco 48h | 110 |
| MAPA (pressão arterial 24h) | 80 |
| Ecocardiograma transtorácico | 120 |
| Ecografia músculo-esquelética | 70 |
| Densitometria óssea (DEXA) | 65 |
| Citologia cervical (Pap smear) | 45 |
| Ecografia pélvica transvaginal | 75 |
| Ecografia obstétrica (1.º trimestre) | 80 |
| Rastreio combinado 1.º trimestre | 180 |
| Certificado médico de aptidão | 35 |
| Relatório médico | 40 |
| Renovação de receita (via portal) | 15 |
| Vacinação (gripe sazonal) | 25 (+ custo da vacina) |
| Vacinação (HPV) | 30 (+ custo da vacina) |

### 7.2 Pacotes / Check-Ups (5 itens)

| Pacote | Conteúdo resumido | Preço (€) |
|---|---|---|
| Check-Up Jovem (18–35 anos) | Consulta MG + Hemograma + Bioquímica básica + Pressão arterial + IMC | 110 |
| Check-Up Executive (35–65 anos) | Consulta MG + ECG + Hemograma + Bioquímica completa + TSH + PSA/Citologia | 185 |
| Check-Up Sénior (+65 anos) | Consulta MG + ECG + Hemograma + Bioquímica completa + TSH + PSA/Citologia + Densitometria | 225 |
| Rastreio Cardiovascular | Consulta Cardiologia + ECG + Perfil lipídico + Glicemia + Avaliação de risco | 130 |
| Rastreio Oncológico Feminino | Consulta Ginecologia + Citologia + Ecografia pélvica + CA-125 | 165 |

**Limitação do schema:** `ICatalogOffer.professionalId` é obrigatório. Estes serviços são multi-componente
(pacotes) ou executados por equipa de apoio/laboratório parceiro (CertLab) sem um médico único associado
de forma determinística nos docs. Modelá-los exigiria decisão de arquitectura (ver secção 9).

---

## 8. Tabela de Seguros/Subsistemas (`insuranceCoverages`)

| insurerId | insurerName | coveragePercent | active |
|---|---|---|---|
| `seg-fidelidade-multicare` | Fidelidade / Multicare | não disponível nos docs | true |
| `seg-advancecare` | AdvanceCare | não disponível nos docs | true |
| `seg-medis` | Médis (Grupo Ageas) | não disponível nos docs | true |
| `seg-gnb-seguros` | GNB Seguros | não disponível nos docs | true |
| `seg-allianz-care` | Allianz Care | não disponível nos docs | true |
| `seg-axa-saude` | AXA Saúde | não disponível nos docs | true |
| `seg-tranquilidade-saude` | Tranquilidade Saúde | não disponível nos docs | true |
| `seg-real-vida-seguros` | Real Vida Seguros | não disponível nos docs | true |
| `sub-adse` | ADSE | 60–80% (aproximado, não exacto — não usar directamente como número) | true |
| `sub-iasfa` | IASFA | não disponível nos docs | true |
| `sub-pt-acs` | PT ACS | não disponível nos docs | true |
| `sub-esis` | eSIS | não disponível nos docs | true |

Fonte: `precos-seguros.md` (secção "Seguradoras e Subsistemas de Saúde Convencionados") e
`perguntas-frequentes.md` (referência qualitativa à ADSE: *"normalmente 60-80% da tabela ADSE"*).
Nenhuma outra seguradora/subsistema tem percentagem numérica nos documentos — apenas indicação de quais
especialidades cada uma cobre (informação qualitativa, não modelável em `coveragePercent`).

---

## 9. O que ainda falta

1. **Percentagens exactas de cobertura por seguradora** — nenhum dos 12 seguros/subsistemas tem uma
   percentagem numérica exacta e fiável nos docs (mesmo a referência à ADSE é qualitativa e aproximada).
   **Acção:** pedir à administração da clínica as tabelas de comparticipação reais por seguradora.

2. **Decisão de arquitectura — exames/pacotes sem profissional obrigatório** — o schema `ICatalogOffer`
   exige `professionalId`. Os 16 exames/procedimentos e 5 pacotes de check-up não têm um profissional
   individual associado de forma inequívoca nos docs (são realizados por equipa de enfermagem, laboratório
   parceiro, ou combinam múltiplas especialidades num só pacote).
   **Acção:** decidir se o schema deve evoluir para suportar `professionalId` opcional, um tipo de
   "serviço genérico não associado a profissional", ou se se aceita um workaround (ex.: atribuir a um
   profissional "responsável" fictício por especialidade).

3. **Confirmar se algum profissional tem mais de uma especialidade** — o schema actual só suporta uma
   `specialtyId` por profissional. Nos docs, todos os 11 profissionais têm apenas uma especialidade
   listada, mas não há confirmação explícita da administração de que nenhum acumula funções.
   **Acção:** confirmar com a clínica.

4. **Confirmar se a teleconsulta deve ser modelada como serviço/oferta separada** — os docs indicam que
   Medicina Geral (seguimento), Psicologia e Nutrição oferecem teleconsulta ao mesmo preço da consulta
   presencial, mas o schema actual (`services`/`offers`) não distingue modalidade (presencial vs. remota).
   **Acção:** decidir se a teleconsulta precisa de `serviceId` próprio (ex.: `svc-teleconsulta-seguimento`)
   ou se é apenas um atributo/flag da mesma offer.

5. **Confirmar estado `active` de cada unidade/especialidade/profissional** — os docs não mencionam
   nenhuma unidade, especialidade ou profissional inactivo, ausente ou descontinuado. Assumiu-se
   `active: true` para todos os registos deste documento.
   **Acção:** confirmar com a clínica antes de qualquer ingestão real no `OperationalCatalogModel`.

6. *(Adicional, identificado durante a extracção)* **Atribuição da sessão de casal em Psicologia** —
   os docs não especificam qual dos dois psicólogos (Dr. Tiago Rocha / Dra. Leonor Figueiredo) realiza
   sessões de casal. Assumiu-se que ambos oferecem o serviço (secção 6).
   **Acção:** confirmar com a clínica.
