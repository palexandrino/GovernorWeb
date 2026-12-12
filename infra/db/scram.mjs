// Gera o verificador SCRAM-SHA-256 de uma senha, no formato aceito por
// CREATE/ALTER ROLE ... PASSWORD (RFC 5802 e RFC 7677, 4096 iterações como o PostgreSQL).
// Assim o servidor recebe só o verificador: a senha em texto não aparece em log de erro.
//
// Uso: node infra/db/scram.mjs NOME_DA_VARIAVEL   (lê a senha da variável de ambiente)
import { createHash, createHmac, pbkdf2Sync, randomBytes } from "node:crypto";

const nome = process.argv[2];
const senha = nome ? process.env[nome] : undefined;
if (!senha) {
  console.error("Informe o nome de uma variável de ambiente com a senha.");
  process.exit(1);
}
// Sem SASLprep: senhas não ASCII podem não bater com o cliente. Exigimos ASCII imprimível.
if (!/^[\x20-\x7e]+$/.test(senha)) {
  console.error(`${nome} precisa ter só caracteres ASCII imprimíveis.`);
  process.exit(1);
}

export function verificadorScram(texto, sal = randomBytes(16), iteracoes = 4096) {
  const salgada = pbkdf2Sync(texto, sal, iteracoes, 32, "sha256");
  const chaveCliente = createHmac("sha256", salgada).update("Client Key").digest();
  const chaveArmazenada = createHash("sha256").update(chaveCliente).digest();
  const chaveServidor = createHmac("sha256", salgada).update("Server Key").digest();
  return `SCRAM-SHA-256$${iteracoes}:${sal.toString("base64")}$${chaveArmazenada.toString("base64")}:${chaveServidor.toString("base64")}`;
}

process.stdout.write(verificadorScram(senha));
