// Importação automática do estoque (usada pelo robô do G2 no computador da farmácia).
// Protegida pela chave da variável IMPORT_KEY (header "X-Chave-Importacao").
const { Router } = require('express');
const { spawn } = require('child_process');
const crypto = require('crypto');
const multer = require('multer');
const { Products, sequelize } = require('../../Database/models');

const upload = multer({ limits: { fileSize: 50 * 1024 * 1024 } });
const importarRoutes = Router();

// ---- botão "Atualizar estoque" da tela inicial ----
// O site não consegue rodar nada no computador do G2. Então o botão só deixa um pedido aqui,
// e o robô (que olha a cada minuto) vê o pedido, gera o relatório no G2 e envia.
const ROBO_OFFLINE_MS = 3 * 60 * 1000;      // robô sem dar sinal há mais que isso = computador desligado
const PEDIDO_EXPIRA_MS = 15 * 60 * 1000;    // pedido que ninguém pegou nem terminou some depois disso
const pedido = { estado: 'livre', pedidoEm: null, inicioEm: null, fimEm: null, produtos: null, erro: null, roboVistoEm: null };

function limparVencido() {
  const ref = pedido.inicioEm || pedido.pedidoEm;
  if (['pedido', 'rodando'].includes(pedido.estado) && ref && Date.now() - ref > PEDIDO_EXPIRA_MS) {
    pedido.estado = 'erro';
    pedido.erro = 'o computador do G2 não respondeu a tempo';
    pedido.fimEm = Date.now();
  }
}

function statusPedido() {
  limparVencido();
  const iso = (t) => (t ? new Date(t).toISOString() : null);
  return {
    estado: pedido.estado,
    pedidoEm: iso(pedido.pedidoEm),
    inicioEm: iso(pedido.inicioEm),
    fimEm: iso(pedido.fimEm),
    produtos: pedido.produtos,
    erro: pedido.erro,
    roboOnline: !!pedido.roboVistoEm && Date.now() - pedido.roboVistoEm < ROBO_OFFLINE_MS,
  };
}

importarRoutes.get('/importar/status', (_req, res) => res.json(statusPedido()));

importarRoutes.post('/importar/pedido', (_req, res) => {
  limparVencido();
  if (!['pedido', 'rodando'].includes(pedido.estado)) {
    Object.assign(pedido, { estado: 'pedido', pedidoEm: Date.now(), inicioEm: null, fimEm: null, produtos: null, erro: null });
  }
  res.json(statusPedido());
});

// O robô pergunta se tem pedido (e assim também avisa que o computador está ligado).
importarRoutes.get('/importar/pedido-pendente', (req, res) => {
  if (!chaveValida(req)) return res.status(401).json({ ok: false });
  limparVencido();
  pedido.roboVistoEm = Date.now();
  if (pedido.estado !== 'pedido') return res.json({ pedido: false });
  pedido.estado = 'rodando';
  pedido.inicioEm = Date.now();
  res.json({ pedido: true });
});

// O robô avisa quando deu erro (o sucesso já é marcado quando o relatório chega em /importar/produtos).
importarRoutes.post('/importar/resultado', (req, res) => {
  if (!chaveValida(req)) return res.status(401).json({ ok: false });
  if (pedido.estado === 'rodando' && req.body && req.body.ok === false) {
    pedido.estado = 'erro';
    pedido.erro = String(req.body.erro || 'erro no robô').slice(0, 300);
    pedido.fimEm = Date.now();
  }
  res.json({ ok: true });
});

const MINIMO_PRODUTOS = Number(process.env.IMPORT_MINIMO || 100);   // relatório com menos que isso é suspeito
const QUEDA_MAXIMA = Number(process.env.IMPORT_QUEDA_MAXIMA || 0.3); // aceita no máximo 30% a menos que o estoque atual

function chaveValida(req) {
  const esperada = process.env.IMPORT_KEY || '';
  const recebida = req.header('X-Chave-Importacao') || '';
  if (esperada.length < 24 || recebida.length !== esperada.length) return false;
  return crypto.timingSafeEqual(Buffer.from(recebida), Buffer.from(esperada));
}

function lerRelatorio(html) {
  return new Promise((resolve, reject) => {
    const py = spawn('python3', ['Relatorio/RelatorioProdutos.py']);
    let out = ''; let err = '';
    py.stdout.on('data', d => { out += d; });
    py.stderr.on('data', d => { err += d; });
    py.on('error', reject);
    py.on('close', code => {
      if (code !== 0) return reject(new Error(err || `leitor saiu com código ${code}`));
      try { resolve(JSON.parse(out)); } catch (e) { reject(new Error('leitor devolveu algo que não é JSON')); }
    });
    py.stdin.write(html); py.stdin.end();
  });
}

importarRoutes.post('/importar/produtos', upload.single('file'), async (req, res) => {
  if (!chaveValida(req)) return res.status(401).json({ ok: false, erro: 'Chave de importação inválida' });
  if (!req.file) return res.status(400).json({ ok: false, erro: 'Arquivo não enviado' });

  let produtos;
  try {
    produtos = await lerRelatorio(req.file.buffer.toString('utf-8'));
  } catch (e) {
    console.error('importar/produtos: erro no leitor', e.message);
    return res.status(422).json({ ok: false, erro: 'Não consegui ler o relatório' });
  }

  produtos = produtos.filter(p => p.codigo && p.descricao && Number.isInteger(p.quantidade));
  const atual = await Products.count();
  const forcar = req.query.forcar === '1';

  if (produtos.length < MINIMO_PRODUTOS) {
    return res.status(422).json({ ok: false, erro: `Relatório com só ${produtos.length} produtos; nada foi alterado`, atual });
  }
  if (!forcar && atual > 0 && produtos.length < atual * (1 - QUEDA_MAXIMA)) {
    return res.status(422).json({ ok: false, erro: `Relatório com ${produtos.length} produtos, bem menos que os ${atual} de agora; nada foi alterado`, atual });
  }

  // Apaga e recria tudo de uma vez: se algo falhar no meio, o estoque antigo continua.
  try {
    await sequelize.transaction(async (t) => {
      await Products.destroy({ where: {}, transaction: t });
      for (let i = 0; i < produtos.length; i += 500) {
        await Products.bulkCreate(produtos.slice(i, i + 500), { transaction: t });
      }
    });
  } catch (e) {
    console.error('importar/produtos: erro ao gravar', e.message);
    return res.status(500).json({ ok: false, erro: 'Erro ao gravar; o estoque anterior foi mantido' });
  }

  if (pedido.estado === 'rodando' || pedido.estado === 'pedido') {
    Object.assign(pedido, { estado: 'ok', fimEm: Date.now(), produtos: produtos.length, erro: null });
  }
  console.log(`importar/produtos: ${produtos.length} produtos (antes ${atual})`);
  return res.json({ ok: true, produtos: produtos.length, antes: atual, em: new Date().toISOString() });
});

module.exports = importarRoutes;
