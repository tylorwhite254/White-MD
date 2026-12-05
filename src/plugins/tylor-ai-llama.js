"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
const axios_1 = __importDefault(require("axios"));
const { askFree } = require('../lib/ai-providers');
const askAI = (query) => askFree(query);
exports.default = {
    command: 'llama',
    aliases: ['ai', 'chat', 'ask'],
    category: 'ai',
    description: 'Ask a question to AI',
    usage: '.llama <question>',
    async handler(sock, message, args, context) {
        const chatId = context.chatId;
        const query = args.join(' ').trim();
        if (!query) {
            return sock.sendMessage(chatId, { text: `🤖 *AI Assistant*\n\nUsage: \`.llama <your question>\`\nExample: \`.llama explain quantum physics\`` }, { quoted: message });
        }
        try {
            await sock.sendMessage(chatId, { react: { text: '🤖', key: message.key } });
            const answer = await askAI(query);
            await sock.sendMessage(chatId, { text: answer }, { quoted: message });
        }
        catch (error) {
            console.error('AI Command Error:', error.message);
            await sock.sendMessage(chatId, { text: '❌ Failed to get AI response. Please try again later.' }, { quoted: message });
        }
    }
};
