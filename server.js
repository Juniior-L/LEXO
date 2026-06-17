const os = require("os");
const express = require("express");
const http = require("http");
const path = require("path");
const { WebSocketServer, WebSocket } = require("ws");

const PORT = Number(process.env.PORT) || 3000;
const app = express();
const servidor = http.createServer(app);
const wss = new WebSocketServer({ server: servidor });

app.use(express.static(path.join(__dirname)));

function ipPlacaRede() {
    const interfaces = os.networkInterfaces();
    for (const name of Object.keys(interfaces)) {
        for (const iface of interfaces[name]) {
            if (iface.family === 'IPv4' && !iface.internal) {
                return iface.address;
            }
        }
    }
    return '127.0.0.1';
}

const jogadores = new Map();
let estadoJogo = 'aguardando';
let rodadaAtual = 0;
const TOTAL_RODADAS = 10;
let respostasRodada = new Map();
let timerRodada = null;
let timerTick = null;
let tempoRestante = 0;
let desafioAtual = null;

const letras = ['A', 'B', 'C', 'D', 'E', 'F', 'G', 'L', 'M', 'N', 'P', 'R', 'S', 'T', 'V'];
const categorias = ['animal', 'fruta', 'país', 'cidade', 'nome', 'cor', 'objeto', 'comida', 'profissão', 'esporte'];
const palavrasRima = ['gato', 'bolo', 'cama', 'mesa', 'porta', 'rio', 'sol', 'mar', 'pé', 'dor'];

function resetSala() {
    jogadores.clear();
    estadoJogo = 'aguardando';
    rodadaAtual = 0;
    respostasRodada.clear();
    if (timerRodada) clearTimeout(timerRodada);
    if (timerTick) clearInterval(timerTick);
}

function getRandom(arr) {
    return arr[Math.floor(Math.random() * arr.length)];
}

function gerarDesafio() {
    const tipos = ['maior', 'menor', 'contem', 'categoria', 'rima', 'letra_do_meio'];
    const tipo = getRandom(tipos);
    let desafioTexto = "";
    let referencia = "";

    switch (tipo) {
        case 'maior':
            referencia = getRandom(letras);
            desafioTexto = `Maior palavra começando com ${referencia}`;
            break;
        case 'menor':
            referencia = getRandom(letras);
            desafioTexto = `Menor palavra com a letra ${referencia}`;
            break;
        case 'contem':
            const subs = ['BR', 'CR', 'PR', 'TR', 'NH', 'LH', 'CH', 'SS', 'RR', 'MENT'];
            referencia = getRandom(subs);
            desafioTexto = `Palavra que contenha '${referencia}'`;
            break;
        case 'categoria':
            const cat = getRandom(categorias);
            referencia = getRandom(letras);
            desafioTexto = `Um(a) ${cat} com a letra ${referencia}`;
            break;
        case 'rima':
            referencia = getRandom(palavrasRima);
            desafioTexto = `Palavra que rima com '${referencia}'`;
            break;
        case 'letra_do_meio':
            referencia = getRandom(letras);
            desafioTexto = `Palavra com a letra ${referencia} no meio`;
            break;
    }

    return { tipo, texto: desafioTexto, referencia };
}

function normalizar(texto) {
    if (!texto) return "";
    return texto.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase().trim();
}

function rima(palavra1, palavra2) {
    if (palavra1.length < 2 || palavra2.length < 2) return false;
    const suffixLen = Math.min(3, Math.min(palavra1.length, palavra2.length));
    return palavra1.slice(-suffixLen) === palavra2.slice(-suffixLen);
}

function enviar(socket, obj) {
    if (socket.readyState === WebSocket.OPEN) {
        socket.send(JSON.stringify(obj));
    }
}

function broadcast(obj) {
    for (const [socket] of jogadores) {
        enviar(socket, obj);
    }
}

function avaliarRespostas() {
    if (estadoJogo !== 'jogando') return;
    
    const socks = Array.from(jogadores.keys());
    const sock1 = socks[0];
    const sock2 = socks[1];
    
    let p1 = jogadores.get(sock1);
    let p2 = jogadores.get(sock2);
    
    let r1 = normalizar(respostasRodada.get(sock1) || "");
    let r2 = normalizar(respostasRodada.get(sock2) || "");

    let vencedorSock = null;
    let explicacao = "";
    let validade1 = false;
    let validade2 = false;

    function checkValidade(resp, tipo, ref) {
        if (!resp) return false;
        try {
            switch (tipo) {
                case 'maior': return resp.startsWith(ref.toLowerCase());
                case 'menor': return resp.includes(ref.toLowerCase()) && resp.length >= 2;
                case 'contem': return resp.includes(ref.toLowerCase());
                case 'categoria': return resp.startsWith(ref.toLowerCase());
                case 'rima': return rima(resp, normalizar(ref));
                case 'letra_do_meio':
                    const midIndex = Math.floor(resp.length / 2);
                    const midIndex2 = resp.length % 2 === 0 ? midIndex - 1 : midIndex;
                    return resp[midIndex] === ref.toLowerCase() || resp[midIndex2] === ref.toLowerCase();
            }
        } catch (e) {
            console.error("Erro ao validar", e);
            return false;
        }
        return false;
    }

    validade1 = checkValidade(r1, desafioAtual.tipo, desafioAtual.referencia);
    validade2 = checkValidade(r2, desafioAtual.tipo, desafioAtual.referencia);

    if (!validade1 && !validade2) {
        explicacao = "Nenhum enviou uma resposta válida. Empate!";
    } else if (validade1 && !validade2) {
        vencedorSock = sock1;
        explicacao = `${p1.nome} enviou uma palavra válida, oponente não.`;
    } else if (!validade1 && validade2) {
        vencedorSock = sock2;
        explicacao = `${p2.nome} enviou uma palavra válida, oponente não.`;
    } else {
        if (r1 === r2) {
            explicacao = "Ambos enviaram a mesma palavra! Empate!";
        } else {
            if (['maior', 'contem', 'categoria', 'rima', 'letra_do_meio'].includes(desafioAtual.tipo)) {
                if (r1.length > r2.length) {
                    vencedorSock = sock1;
                    explicacao = `${p1.nome} venceu por ter a palavra maior!`;
                } else if (r2.length > r1.length) {
                    vencedorSock = sock2;
                    explicacao = `${p2.nome} venceu por ter a palavra maior!`;
                } else {
                    explicacao = "As palavras têm o mesmo tamanho! Empate!";
                }
            } else if (desafioAtual.tipo === 'menor') {
                if (r1.length < r2.length) {
                    vencedorSock = sock1;
                    explicacao = `${p1.nome} venceu por ter a palavra menor!`;
                } else if (r2.length < r1.length) {
                    vencedorSock = sock2;
                    explicacao = `${p2.nome} venceu por ter a palavra menor!`;
                } else {
                    explicacao = "As palavras têm o mesmo tamanho! Empate!";
                }
            }
        }
    }

    if (vencedorSock) {
        let v = jogadores.get(vencedorSock);
        v.pontos += 1;
    }

    let result = {
        tipo: 'resultado_rodada',
        respostas: {},
        vencedor: vencedorSock ? jogadores.get(vencedorSock).id : null,
        pontuacao: {},
        explicacao: explicacao
    };
    
    if (p1) { result.respostas[p1.id] = r1; result.pontuacao[p1.id] = p1.pontos; }
    if (p2) { result.respostas[p2.id] = r2; result.pontuacao[p2.id] = p2.pontos; }

    broadcast(result);

    setTimeout(() => {
        iniciarRodada();
    }, 3000);
}

function iniciarRodada() {
    if (jogadores.size < 2) return;
    
    rodadaAtual++;
    respostasRodada.clear();
    
    if (rodadaAtual > TOTAL_RODADAS) {
        finalizarJogo();
        return;
    }

    desafioAtual = gerarDesafio();
    
    broadcast({
        tipo: 'nova_rodada',
        rodada: rodadaAtual,
        total: TOTAL_RODADAS,
        desafio: desafioAtual.texto,
        desafioTipo: desafioAtual.tipo,
        referencia: desafioAtual.referencia,
        tempoMs: 10000
    });

    tempoRestante = 10;
    
    if (timerTick) clearInterval(timerTick);
    timerTick = setInterval(() => {
        tempoRestante--;
        broadcast({ tipo: 'tick', segundosRestantes: Math.max(0, tempoRestante) });
        if (tempoRestante <= 0) {
            clearInterval(timerTick);
        }
    }, 1000);

    if (timerRodada) clearTimeout(timerRodada);
    timerRodada = setTimeout(() => {
        clearInterval(timerTick);
        avaliarRespostas();
    }, 10000);
}

function finalizarJogo() {
    estadoJogo = 'fim';
    const socks = Array.from(jogadores.keys());
    let p1 = jogadores.get(socks[0]);
    let p2 = jogadores.get(socks[1]);
    
    let pontuacao = {};
    let vencedor = null; 
    
    if (p1 && p2) {
        pontuacao[p1.id] = p1.pontos;
        pontuacao[p2.id] = p2.pontos;
        
        if (p1.pontos > p2.pontos) vencedor = { id: p1.id, nome: p1.nome };
        else if (p2.pontos > p1.pontos) vencedor = { id: p2.id, nome: p2.nome };
    }

    broadcast({ tipo: 'fim_de_jogo', pontuacao, vencedor });
    
    setTimeout(() => {
        resetSala();
        broadcast({ tipo: 'oponente_desconectou' });
    }, 5000);
}

wss.on('connection', (socket) => {
    const id = Math.random().toString(36).substr(2, 9);
    
    socket.on('message', (raw) => {
        let msg;
        try {
            msg = JSON.parse(String(raw));
        } catch (err) {
            enviar(socket, { tipo: "erro", texto: "Envie JSON válido" });
            return;
        }

        if (msg.tipo === 'entrar') {
            if (jogadores.size >= 2) {
                enviar(socket, { tipo: 'sala_cheia' });
                return;
            }

            jogadores.set(socket, { id: id, nome: msg.nome, pontos: 0 });
            
            if (jogadores.size === 1) {
                enviar(socket, { tipo: 'aguardando_oponente' });
            } else if (jogadores.size === 2) {
                estadoJogo = 'jogando';
                const socks = Array.from(jogadores.keys());
                const sock1 = socks[0];
                const sock2 = socks[1];
                const p1 = jogadores.get(sock1);
                const p2 = jogadores.get(sock2);
                
                enviar(sock1, { tipo: 'jogo_iniciando', voce: { id: p1.id, nome: p1.nome }, oponente: { id: p2.id, nome: p2.nome } });
                enviar(sock2, { tipo: 'jogo_iniciando', voce: { id: p2.id, nome: p2.nome }, oponente: { id: p1.id, nome: p1.nome } });
                
                setTimeout(() => {
                    iniciarRodada();
                }, 2000);
            }
        } else if (msg.tipo === 'resposta') {
            if (estadoJogo !== 'jogando') return;
            if (!jogadores.has(socket)) return;
            
            respostasRodada.set(socket, msg.palavra);
            
            if (respostasRodada.size === 2) {
                if (timerRodada) clearTimeout(timerRodada);
                if (timerTick) clearInterval(timerTick);
                avaliarRespostas();
            }
        }
    });

    socket.on('close', () => {
        if (jogadores.has(socket)) {
            jogadores.delete(socket);
            broadcast({ tipo: 'oponente_desconectou' });
            resetSala();
        }
    });
});

servidor.listen(PORT, () => {
    console.log(`\n==============================================`);
    console.log(`LEXO - Battle de Palavras Iniciado!`);
    console.log(`Jogadores na mesma rede devem acessar:`);
    console.log(`---> http://${ipPlacaRede()}:${PORT} <---`);
    console.log(`==============================================\n`);
});
