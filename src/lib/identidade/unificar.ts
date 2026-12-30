/**
 * Unificação de pessoas: liga as contas de todas as fontes à mesma pessoa.
 *
 * Ordem de chaves: matrícula (employeeId / ID externo da organização) e, sem ela,
 * o e-mail (mail, UPN ou e-mail primário do Google). Contas de serviço e de aplicação
 * não viram pessoa. Vínculos feitos à mão (pessoa_fixada) nunca são alterados aqui.
 *
 * Matrícula é texto livre de cada fonte: "1001" no Entra e "1001" no Google podem ser
 * pessoas diferentes. Quando matrícula e e-mail apontam para pessoas diferentes, a conta
 * NÃO é vinculada automaticamente: vira conflito (constatação) para vínculo manual.
 */
import type { TransacaoOrganizacao } from "@/lib/db/prisma";

export interface ContaParaUnificar {
  id: string;
  pessoaId: string | null;
  email: string | null;
  login: string | null;
  matricula: string | null;
  nomeExibicao: string | null;
  tipo: string;
  habilitada: boolean | null;
  removidaEm: Date | null;
}

export interface PessoaExistente {
  id: string;
  emailPrincipal: string | null;
  matricula: string | null;
}

/** E-mail usado para unificar: o e-mail da conta ou, se o login tiver formato de e-mail, o login. */
export function emailDaConta(c: Pick<ContaParaUnificar, "email" | "login">): string | null {
  if (c.email) return c.email;
  return c.login && /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(c.login) ? c.login.toLowerCase() : null;
}

/** Situação da pessoa a partir das contas: alguma habilitada = ATIVA; todas desabilitadas ou removidas = INATIVA. */
export function situacaoDaPessoa(contas: Pick<ContaParaUnificar, "habilitada" | "removidaEm">[]): "ATIVA" | "INATIVA" | "DESCONHECIDA" {
  if (contas.length === 0) return "DESCONHECIDA";
  if (contas.some((c) => c.habilitada === true && !c.removidaEm)) return "ATIVA";
  if (contas.every((c) => c.habilitada === false || c.removidaEm)) return "INATIVA";
  return "DESCONHECIDA";
}

export interface PlanoUnificacao {
  /** Pessoas a criar, identificadas por uma chave temporária. */
  novas: { chave: string; nomeExibicao: string; emailPrincipal: string | null; matricula: string | null }[];
  /** Conta → pessoa existente (id) ou nova (chave temporária prefixada por "nova:"). */
  vinculos: { contaId: string; destino: string }[];
  /** Contas não vinculadas porque matrícula e e-mail indicam pessoas diferentes. */
  conflitos: string[];
}

/** Calcula os vínculos sem tocar no banco (testável à parte). */
export function planejarUnificacao(contas: ContaParaUnificar[], pessoas: PessoaExistente[]): PlanoUnificacao {
  const porMatricula = new Map(pessoas.filter((p) => p.matricula).map((p) => [p.matricula as string, p]));
  const porEmail = new Map(pessoas.filter((p) => p.emailPrincipal).map((p) => [p.emailPrincipal as string, p]));
  const novas = new Map<string, PlanoUnificacao["novas"][number]>();
  const vinculos: PlanoUnificacao["vinculos"] = [];
  const conflitos: string[] = [];
  // E-mails diferentes para a mesma matrícula indicam pessoas diferentes.
  const divergem = (a: string | null, b: string | null) => Boolean(a && b && a !== b);

  for (const c of contas) {
    if (c.tipo !== "USUARIO" && c.tipo !== "CONVIDADO") continue;
    const email = emailDaConta(c);
    const matricula = c.matricula;
    if (!email && !matricula) continue;

    const pM = matricula ? porMatricula.get(matricula) : undefined;
    const pE = email ? porEmail.get(email) : undefined;
    if ((pM && pE && pM.id !== pE.id) || (pM && divergem(pM.emailPrincipal, email))) {
      conflitos.push(c.id);
      continue;
    }

    const existente = pM?.id ?? pE?.id;
    let destino: string;
    if (existente) {
      destino = existente;
    } else {
      const chave = matricula ? `m:${matricula}` : `e:${email}`;
      // Outra conta já criou a mesma pessoa nesta rodada (por matrícula ou por e-mail).
      const nM = matricula ? [...novas.values()].find((n) => n.matricula === matricula) : undefined;
      const nE = email ? [...novas.values()].find((n) => n.emailPrincipal === email) : undefined;
      if ((nM && nE && nM !== nE) || (nM && divergem(nM.emailPrincipal, email))) {
        conflitos.push(c.id);
        continue;
      }
      const jaPlanejada = novas.get(chave) ?? nM ?? nE;
      if (jaPlanejada) {
        destino = `nova:${jaPlanejada.chave}`;
        if (!jaPlanejada.emailPrincipal && email) jaPlanejada.emailPrincipal = email;
        if (!jaPlanejada.matricula && matricula) jaPlanejada.matricula = matricula;
      } else {
        novas.set(chave, { chave, nomeExibicao: c.nomeExibicao ?? email ?? matricula ?? "Sem nome", emailPrincipal: email, matricula });
        destino = `nova:${chave}`;
      }
    }
    if (destino !== c.pessoaId) vinculos.push({ contaId: c.id, destino });
  }
  return { novas: [...novas.values()], vinculos, conflitos };
}

export async function unificarPessoas(
  tx: TransacaoOrganizacao,
  organizacaoId: string,
): Promise<{ pessoasNovas: number; vinculos: number; conflitos: string[] }> {
  const contas = await tx.conta.findMany({
    where: { pessoaFixada: false },
    select: { id: true, pessoaId: true, email: true, login: true, matricula: true, nomeExibicao: true, tipo: true, habilitada: true, removidaEm: true },
  });
  const pessoas = await tx.pessoa.findMany({ select: { id: true, emailPrincipal: true, matricula: true } });
  const plano = planejarUnificacao(contas, pessoas);

  const idNova = new Map<string, string>();
  for (const n of plano.novas) {
    const criada = await tx.pessoa.create({
      data: { organizacaoId, nomeExibicao: n.nomeExibicao.slice(0, 300), emailPrincipal: n.emailPrincipal, matricula: n.matricula },
      select: { id: true },
    });
    idNova.set(`nova:${n.chave}`, criada.id);
  }
  for (const v of plano.vinculos) {
    const pessoaId = v.destino.startsWith("nova:") ? idNova.get(v.destino) : v.destino;
    if (pessoaId) await tx.conta.update({ where: { id: v.contaId }, data: { pessoaId } });
  }

  // Situação de cada pessoa a partir das contas ligadas.
  const todas = await tx.pessoa.findMany({ select: { id: true, situacao: true, contas: { select: { habilitada: true, removidaEm: true } } } });
  for (const p of todas) {
    const situacao = situacaoDaPessoa(p.contas);
    // DESLIGADA vem de fonte de RH (fase futura) e não é rebaixada pela coleta de diretório.
    if (p.situacao !== "DESLIGADA" && p.situacao !== situacao) {
      await tx.pessoa.update({ where: { id: p.id }, data: { situacao, atualizadaEm: new Date() } });
    }
  }
  return { pessoasNovas: plano.novas.length, vinculos: plano.vinculos.length, conflitos: plano.conflitos };
}
