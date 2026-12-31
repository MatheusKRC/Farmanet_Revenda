// Importação automática do estoque (usada pelo robô do G2 no computador da farmácia).
// Protegida pela chave da variável IMPORT_KEY (header "X-Chave-Importacao").
const { Router } = require('express');
const { spawn } = require('child_process');
const crypto = require('crypto');
const multer = require('multer');
const { Products, sequelize } = require('../../Database/models');

const upload = multer({ limits: { fileSize: 50 * 1024 * 1024 } });
const importarRoutes = Router();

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

  console.log(`importar/produtos: ${produtos.length} produtos (antes ${atual})`);
  return res.json({ ok: true, produtos: produtos.length, antes: atual, em: new Date().toISOString() });
});

module.exports = importarRoutes;
