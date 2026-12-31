"""
Robô do estoque — Farmanet
Gera no G2 Loja a "Relação de Produtos" (estoque >= 1), salva em HTML
e envia para o Terminal de Revenda. Se algo der errado, avisa no celular
pelo Farmanet Equipe e mantém o estoque do dia anterior.

Uso:
  python robo_estoque.py            -> roda tudo (gera, salva e envia)
  python robo_estoque.py --teste    -> gera e salva, mas NÃO envia
  python robo_estoque.py --calibrar -> grava a posição do botão "Salvar relatório"
  python robo_estoque.py --enviar ARQUIVO.HTML -> só envia um arquivo já salvo
"""
import configparser
import datetime as dt
import glob
import logging
import os
import re
import sys
import time

import requests

PASTA = os.path.dirname(os.path.abspath(__file__))
CFG = configparser.ConfigParser()
CFG.read(os.path.join(PASTA, 'config.ini'), encoding='utf-8')

def cfg(secao, chave, padrao=None):
    return CFG.get(secao, chave, fallback=padrao)

PASTA_RELATORIOS = cfg('robo', 'pasta_relatorios', os.path.join(PASTA, 'relatorios'))
os.makedirs(PASTA_RELATORIOS, exist_ok=True)
logging.basicConfig(
    filename=os.path.join(PASTA, 'robo_estoque.log'), level=logging.INFO, encoding='utf-8',
    format='%(asctime)s %(levelname)s %(message)s')
log = logging.getLogger('robo')


class Falha(Exception):
    pass


# ---------- avisos ----------
def avisar(mensagem, titulo='Robô do estoque'):
    log.warning('AVISO: %s', mensagem)
    url, chave = cfg('equipe', 'url'), cfg('equipe', 'chave_robo')
    if not url or not chave:
        return
    try:
        requests.post(url.rstrip('/') + '/api/robo/alerta', json={'titulo': titulo, 'mensagem': mensagem},
                      headers={'X-Chave-Robo': chave}, timeout=30)
    except Exception as e:  # sem internet etc.: fica só no log
        log.error('não consegui mandar o aviso: %s', e)


# ---------- G2 ----------
def esperar_janela(app, titulo_re, segundos):
    from pywinauto.timings import TimeoutError as PwaTimeout
    try:
        janela = app.window(title_re=titulo_re)
        janela.wait('exists visible', timeout=segundos, retry_interval=1)
        return janela
    except PwaTimeout:
        raise Falha(f'a janela "{titulo_re}" não apareceu em {segundos}s')


def fechar_sobras(app):
    """Fecha telas que ficaram abertas de uma tentativa anterior."""
    for titulo in (r'Salvar relat.*', r'Visualiza.*o do Relat.*rio', r'Rela.*o de Produtos'):
        try:
            j = app.window(title_re=titulo)
            if j.exists(timeout=1):
                j.close()
                time.sleep(1)
        except Exception:
            pass


def ajustar_estoque_minimo(dlg):
    """Coloca 'Estoque: Maior ou Igual 1' na tela de opções."""
    combo_alvo = None
    for combo in dlg.children(class_name_re='.*ComboBox.*'):
        try:
            if any('Maior ou Igual' in t for t in combo.item_texts()):
                combo_alvo = combo
                break
        except Exception:
            continue
    if combo_alvo is None:
        raise Falha('não achei o campo "Estoque" na Relação de Produtos')
    combo_alvo.select('Maior ou Igual')

    r = combo_alvo.rectangle()
    campos = [c for c in dlg.children(class_name_re='.*Edit.*')
              if abs(c.rectangle().top - r.top) < 8 and c.rectangle().left > r.right - 2]
    if not campos:
        raise Falha('não achei o número ao lado de "Maior ou Igual"')
    campo = min(campos, key=lambda c: c.rectangle().left)
    campo.set_edit_text(cfg('robo', 'estoque_minimo', '1'))


def clicar_salvar_relatorio(prev):
    """O botão 'Salvar relatório' da pré-visualização é só um ícone, então clicamos pela posição."""
    x = int(cfg('g2', 'salvar_x', '271'))
    y = int(cfg('g2', 'salvar_y', '15'))
    prev.set_focus()
    prev.click_input(coords=(x, y))


def gerar_relatorio(destino):
    from pywinauto import Application
    try:
        app = Application(backend='win32').connect(title_re=r'G2 Farma.*', timeout=10)
    except Exception:
        raise Falha('o G2 Loja não está aberto no computador do escritório')

    fechar_sobras(app)
    principal = app.window(title_re=r'G2 Farma.*')
    principal.set_focus()
    principal.menu_select('Relatórios->Estoque->Relação de Produtos')

    dlg = esperar_janela(app, r'Rela.*o de Produtos', 30)
    ajustar_estoque_minimo(dlg)
    dlg.child_window(title_re=r'.*Imprimir', class_name_re='.*Btn.*|.*Button.*').click()
    log.info('gerando o relatório no G2...')

    prev = esperar_janela(app, r'Visualiza.*o do Relat.*rio', int(cfg('g2', 'espera_relatorio', '600')))
    time.sleep(3)
    clicar_salvar_relatorio(prev)

    salvar = esperar_janela(app, r'Salvar relat.*', 20)
    nome = salvar.child_window(class_name='Edit', found_index=0)
    nome.set_edit_text(destino)
    salvar.child_window(title_re=r'&?Salvar', class_name='Button').click()

    # espera o arquivo terminar de ser gravado
    tamanho, parado = -1, 0
    for _ in range(300):
        time.sleep(1)
        if os.path.exists(destino):
            atual = os.path.getsize(destino)
            parado = parado + 1 if atual == tamanho and atual > 0 else 0
            tamanho = atual
            if parado >= 3:
                break
    else:
        raise Falha('o G2 não terminou de salvar o HTML')

    try:
        prev.close()
        time.sleep(1)
        if dlg.exists(timeout=2):
            dlg.close()
    except Exception:
        pass
    log.info('relatório salvo: %s (%d KB)', destino, tamanho // 1024)


# ---------- conferência e envio ----------
def conferir(arquivo):
    with open(arquivo, encoding='utf-8', errors='ignore') as f:
        html = f.read()
    if 'RELA' not in html.upper() or 'PRODUTOS' not in html.upper():
        raise Falha('o arquivo salvo não parece a Relação de Produtos')
    linhas = len(re.findall(r'left:0px[^>]*>\s*\d{4,}\s*<', html))
    minimo = int(cfg('robo', 'minimo_produtos', '1000'))
    if linhas < minimo:
        raise Falha(f'o relatório veio com só {linhas} produtos (mínimo {minimo}); nada foi enviado')
    log.info('conferido: cerca de %d produtos', linhas)
    return linhas


def enviar(arquivo):
    url, chave = cfg('revenda', 'url'), cfg('revenda', 'chave_importacao')
    if not url or not chave:
        raise Falha('config.ini sem o endereço ou a chave do Terminal de Revenda')
    with open(arquivo, 'rb') as f:
        r = requests.post(url.rstrip('/') + '/importar/produtos', files={'file': (os.path.basename(arquivo), f, 'text/html')},
                          headers={'X-Chave-Importacao': chave}, timeout=600)
    try:
        dados = r.json()
    except ValueError:
        dados = {}
    if r.status_code != 200 or not dados.get('ok'):
        raise Falha('o Terminal recusou: ' + str(dados.get('erro') or f'erro {r.status_code}'))
    log.info('enviado: %s produtos (antes %s)', dados.get('produtos'), dados.get('antes'))
    return dados


def limpar_antigos(manter=7):
    arquivos = sorted(glob.glob(os.path.join(PASTA_RELATORIOS, 'produtos_*.HTML')))
    for velho in arquivos[:-manter]:
        try:
            os.remove(velho)
        except OSError:
            pass


def calibrar():
    from pywinauto import Application, mouse  # noqa: F401
    import win32api
    import win32gui
    app = Application(backend='win32').connect(title_re=r'G2 Farma.*', timeout=10)
    prev = app.window(title_re=r'Visualiza.*o do Relat.*rio')
    if not prev.exists(timeout=2):
        print('Abra a pré-visualização do relatório no G2 (clique em Imprimir) e rode de novo.')
        return
    input('Ponha o mouse em cima do ícone de disquete (Salvar relatório), sem clicar, e aperte Enter aqui...')
    x, y = win32api.GetCursorPos()
    cx, cy = win32gui.ScreenToClient(prev.handle, (x, y))
    if not CFG.has_section('g2'):
        CFG.add_section('g2')
    CFG.set('g2', 'salvar_x', str(cx))
    CFG.set('g2', 'salvar_y', str(cy))
    with open(os.path.join(PASTA, 'config.ini'), 'w', encoding='utf-8') as f:
        CFG.write(f)
    print(f'Gravado: salvar_x={cx}, salvar_y={cy}')


def main():
    args = sys.argv[1:]
    if '--calibrar' in args:
        return calibrar()
    if '--enviar' in args:
        arquivo = args[args.index('--enviar') + 1]
        conferir(arquivo)
        print(enviar(arquivo))
        return

    teste = '--teste' in args
    destino = os.path.join(PASTA_RELATORIOS, 'produtos_' + dt.datetime.now().strftime('%Y-%m-%d_%H%M') + '.HTML')
    log.info('---- início %s ----', '(teste)' if teste else '')
    try:
        gerar_relatorio(destino)
        qtd = conferir(destino)
        if teste:
            print(f'Teste ok: {qtd} produtos em {destino}. Nada foi enviado.')
            return
        dados = enviar(destino)
        if cfg('robo', 'avisar_sucesso', 'nao').lower() in ('sim', 's', '1'):
            avisar(f'Estoque atualizado: {dados.get("produtos")} produtos.', 'Estoque atualizado')
        limpar_antigos()
    except Falha as e:
        avisar(f'Não atualizei o estoque hoje: {e}. O estoque de ontem continua no Terminal.')
        sys.exit(1)
    except Exception as e:
        log.exception('erro inesperado')
        avisar(f'Não atualizei o estoque hoje (erro inesperado: {type(e).__name__}). O estoque de ontem continua no Terminal.')
        sys.exit(1)


if __name__ == '__main__':
    main()
