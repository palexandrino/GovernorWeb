/**
 * Gera o segredo TOTP de um operador que ainda não ativou o MFA.
 * Se o TOTP já está ativo, recusa: trocar o segundo fator exige um fluxo próprio, com o fator atual.
 */
import { NextResponse } from "next/server";
import { getServerSession } from "next-auth";
import QRCode from "qrcode";
import { opcoesAuth } from "@/lib/auth";
import { comOperador, registrarEventoSeguranca } from "@/lib/db/prisma";
import { cifrar } from "@/lib/cripto";
import { chaveTotp } from "@/lib/env";
import { novoSegredoTotp, uriTotp } from "@/lib/totp";
import { consumir, LIMITES } from "@/lib/rate-limit";
import { origemConfiavel } from "@/lib/sessao";

export async function POST(req: Request) {
  if (!origemConfiavel(req)) {
    return NextResponse.json({ erro: "Origem não permitida." }, { status: 403 });
  }

  const sessao = await getServerSession(opcoesAuth);
  const operadorId = sessao?.operador?.id;
  if (!operadorId) return NextResponse.json({ erro: "Não autenticado." }, { status: 401 });

  if (!consumir(`mfa-config:${operadorId}`, LIMITES.configuracaoMfa.limite, LIMITES.configuracaoMfa.janelaMs).permitido) {
    return NextResponse.json({ erro: "Muitas tentativas. Aguarde alguns minutos." }, { status: 429 });
  }

  const operador = await comOperador(operadorId, (tx) =>
    tx.operador.findUnique({ where: { id: operadorId }, select: { email: true, mfa: { select: { ativo: true } } } }),
  );
  if (!operador) return NextResponse.json({ erro: "Não autenticado." }, { status: 401 });
  if (operador.mfa?.ativo) {
    return NextResponse.json({ erro: "O MFA já está configurado." }, { status: 409 });
  }

  // Só sobrescreve um segredo que ainda não foi ativado. A condição também vale na
  // atualização: se outra requisição ativou o MFA entre a leitura e a escrita, nada muda.
  const segredo = novoSegredoTotp();
  const segredoCifrado = cifrar(segredo, chaveTotp(), `totp:${operadorId}`);
  const gravado = await comOperador(operadorId, async (tx) => {
    if (!operador.mfa) {
      await tx.operadorMfa.create({ data: { operadorId, segredoCifrado } });
      return true;
    }
    const r = await tx.operadorMfa.updateMany({
      where: { operadorId, ativo: false },
      data: { segredoCifrado, ultimoPasso: null, atualizadoEm: new Date() },
    });
    return r.count === 1;
  });
  if (!gravado) return NextResponse.json({ erro: "O MFA já está configurado." }, { status: 409 });
  await registrarEventoSeguranca({ tipo: "TOTP_CONFIGURACAO_INICIADA", operadorId });

  const uri = uriTotp(operador.email, segredo);
  const qrCode = await QRCode.toDataURL(uri, { errorCorrectionLevel: "M", margin: 1, width: 220 });

  // O segredo em texto vai só para quem está configurando, uma única vez, e não fica em cache.
  return NextResponse.json({ qrCode, segredo }, { headers: { "Cache-Control": "no-store" } });
}
